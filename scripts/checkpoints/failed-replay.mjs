import { constants } from 'node:fs';
import { link, mkdir, mkdtemp, open, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { maxReplayRequestSlots } from '../../apps/event-collector/dist/collector/collect.js';
import { DetailedReportSchema } from '../../apps/event-collector/dist/collector/report.js';
import { MAX_FAILURE_REPORT_BYTES } from '../../apps/event-collector/dist/maintenance/replay-report.js';
import { incidentSummary } from '../collection/diagnostics.mjs';
import { incidentRequestUrl } from '../collection/incident-evidence.mjs';
import { reportIncidentRoutes } from '../collection/incident-triage.mjs';
import { reportPath } from '../collection/object-paths.mjs';
import {
  objectPointerReadLimit,
  objectPolicy,
  prepareObjectCheckpoint,
  readLatestObjects,
  restoreObjectPaths,
  saveObjectCheckpoint,
  TransferBudget,
} from './objects.mjs';
import { captureRoot, nativeFields, requireFact } from './retained-evidence.mjs';
import { sha256 } from './store.mjs';

const MiB = 1024 ** 2;
const ttl = 14 * 86400000;
const maxGraphs = 8;
const maxGraphBytes = MiB;
const maxRetainedBytes = 4 * MiB;
const maxBindingBytes = 64 * 1024;
const maxReadBytes = 32 * MiB;
const maxPackBytes = 8 * MiB;
const hash = (v) => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
const run = (v) => typeof v === 'string' && /^run:[A-Za-z0-9_-]{1,128}$/.test(v);
const natural = (v) => Number.isSafeInteger(v) && v >= 0;
const instant = (v) =>
  typeof v === 'string' && Number.isFinite(Date.parse(v)) && new Date(v).toISOString() === v;
const bodyPath = (digest) => `${captureRoot}/sha256/${digest}`;
const bindingPath = (runId) => reportPath(`collector:failed-replay:v1:${runId}`);
const sidecarDir = (runId) => `${captureRoot}/runs/${runId.slice(4)}/`;
// Reserved namespace outside native run IDs. Use the existing bounded capture packs.
const priorPath = (digest) => `${captureRoot}/runs/:replay-prior/${digest}.json`;
const own = (v, keys) =>
  v &&
  typeof v === 'object' &&
  Object.keys(v).length === keys.length &&
  keys.every((key) => Object.hasOwn(v, key));

async function readBounded(path, max) {
  const fd = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await fd.stat();
    const { size } = stat;
    requireFact(stat.isFile() && size <= max, 'Replay file exceeds bound');
    const bytes = Buffer.alloc(size + 1);
    let length = 0;
    while (length < bytes.length) {
      const { bytesRead } = await fd.read(bytes, length, bytes.length - length, length);
      if (bytesRead === 0) break;
      length += bytesRead;
    }
    requireFact(length === size, 'Replay file size changed');
    return bytes.subarray(0, length);
  } finally {
    await fd.close();
  }
}

function checkBinding(binding) {
  const contextual = binding?.schemaVersion === 2;
  requireFact(
    own(binding, [
      'schemaVersion',
      'runId',
      'finishedAt',
      'reportSha256',
      'graphs',
      ...(contextual ? ['sourceCommit'] : []),
      ...(contextual && Object.hasOwn(binding, 'workflowRun') ? ['workflowRun'] : []),
    ]) &&
      (contextual ? /^[a-f0-9]{40}$/.test(binding.sourceCommit) : binding.schemaVersion === 1) &&
      (!Object.hasOwn(binding, 'workflowRun') ||
        (natural(binding.workflowRun) && binding.workflowRun > 0)) &&
      run(binding.runId) &&
      instant(binding.finishedAt) &&
      hash(binding.reportSha256) &&
      Array.isArray(binding.graphs) &&
      binding.graphs.length > 0 &&
      binding.graphs.length <= maxGraphs,
    'Invalid replay binding',
  );
  const slots = new Set(),
    sidecars = new Set(),
    sources = new Set(),
    entries = new Map();
  let total = 0;
  for (const graph of binding.graphs) {
    requireFact(
      own(graph, [
        'providerId',
        'sourceId',
        'adapterVersion',
        'requests',
        ...(contextual && Object.hasOwn(graph, 'prior') ? ['prior'] : []),
      ]) &&
        typeof graph.providerId === 'string' &&
        /^provider:[a-z0-9-]+$/.test(graph.providerId) &&
        typeof graph.sourceId === 'string' &&
        /^source:[a-z0-9-]+$/.test(graph.sourceId) &&
        typeof graph.adapterVersion === 'string' &&
        graph.adapterVersion.length > 0 &&
        Array.isArray(graph.requests) &&
        graph.requests.length > 0 &&
        graph.requests.length <= maxReplayRequestSlots,
      'Invalid replay graph',
    );
    const source = `${graph.providerId}/${graph.sourceId}`;
    requireFact(!sources.has(source), 'Ambiguous replay source');
    sources.add(source);
    let prev = -1,
      graphBytes = 0;
    if (Object.hasOwn(graph, 'prior') && graph.prior !== null) {
      const pin = graph.prior;
      requireFact(
        own(pin, ['sha256', 'size']) &&
          hash(pin.sha256) &&
          natural(pin.size) &&
          pin.size > 0 &&
          (!entries.has(priorPath(pin.sha256)) ||
            entries.get(priorPath(pin.sha256)).size === pin.size),
        'Invalid or ambiguous replay prior pin',
      );
      entries.set(priorPath(pin.sha256), pin);
      graphBytes += pin.size;
    }
    for (const r of graph.requests) {
      const prefix = sidecarDir(binding.runId);
      requireFact(
        own(r, ['slot', 'sidecar', 'sidecarSha256', 'sidecarBytes', 'bodySha256', 'bodyBytes']) &&
          natural(r.slot) &&
          r.slot > prev &&
          r.slot < maxReplayRequestSlots &&
          !slots.has(r.slot) &&
          typeof r.sidecar === 'string' &&
          r.sidecar.startsWith(prefix) &&
          /^[a-zA-Z0-9_-]+\.json$/.test(r.sidecar.slice(prefix.length)) &&
          !sidecars.has(r.sidecar) &&
          hash(r.sidecarSha256) &&
          natural(r.sidecarBytes) &&
          r.sidecarBytes > 0 &&
          r.sidecarBytes <= maxBindingBytes &&
          hash(r.bodySha256) &&
          natural(r.bodyBytes) &&
          r.bodyBytes <= maxGraphBytes,
        'Invalid or ambiguous replay slot',
      );
      slots.add(r.slot);
      sidecars.add(r.sidecar);
      prev = r.slot;
      graphBytes += r.sidecarBytes + r.bodyBytes;
      entries.set(r.sidecar, { sha256: r.sidecarSha256, size: r.sidecarBytes });
      const body = bodyPath(r.bodySha256);
      requireFact(
        !entries.has(body) || entries.get(body).size === r.bodyBytes,
        'Ambiguous replay body',
      );
      entries.set(body, { sha256: r.bodySha256, size: r.bodyBytes });
    }
    requireFact(graphBytes <= maxGraphBytes, 'Replay graph exceeds decoded bound');
    total += graphBytes;
  }
  requireFact(total <= maxRetainedBytes, 'Replay closure exceeds decoded bound');
  return { entries, total };
}

const replaySourceStatus = (status) => status === 'failed' || status === 'partial';

function boundReport(binding, bytes) {
  requireFact(sha256(bytes) === binding.reportSha256, 'Replay report does not match binding');
  const report = DetailedReportSchema.parse(JSON.parse(bytes));
  requireFact(
    report.committed &&
      report.commitOutcome === 'committed' &&
      report.collection.runId === binding.runId &&
      Date.parse(report.collection.finishedAt) === Date.parse(binding.finishedAt),
    'Replay requires the committed report',
  );
  const sources = binding.graphs.map((graph) => {
    const provider = report.collection.results.find((p) => p.providerId === graph.providerId);
    const source = provider?.sources.find((s) => s.sourceId === graph.sourceId);
    requireFact(
      provider?.disposition === 'quarantined' &&
        replaySourceStatus(source?.status) &&
        source.adapterVersion === graph.adapterVersion &&
        source.requestCount === graph.requests.length,
      'Replay does not cover the rejected source',
    );
    return source;
  });
  return { report, sources };
}

function checkNative(bytes, binding, request, source) {
  const p = JSON.parse(bytes);
  requireFact(
    own(p, nativeFields) &&
      p.runId === binding.runId &&
      p.attempts === 1 &&
      typeof p.requestedUrl === 'string' &&
      p.requestedUrl === p.finalUrl &&
      p.sha256 === request.bodySha256 &&
      p.bytes === request.bodyBytes &&
      Number.isInteger(p.status) &&
      p.status >= 200 &&
      p.status <= 599 &&
      instant(p.capturedAt) &&
      Date.parse(p.capturedAt) >= Date.parse(source.startedAt) &&
      Date.parse(p.capturedAt) <= Date.parse(source.finishedAt),
    'Replay requires a complete direct single-attempt response',
  );
  return p;
}

/** Before ordinary retention: seal capture-time slots without changing the report or staging tree. */
export async function sealFailedReplayInputs(result, captureDirectory, sourceCommit, pilot) {
  if (
    !result.committed ||
    !result.reportPath ||
    !result.replayRequests?.length ||
    !run(result.runId)
  )
    return null;
  try {
    const report = await readBounded(result.reportPath, MAX_FAILURE_REPORT_BYTES);
    const { collection } = result;
    const routes =
      pilot &&
      new Map(
        reportIncidentRoutes(
          incidentSummary(
            collection,
            collection.registry,
            undefined,
            undefined,
            undefined,
            result.failedRequests,
          ).providers,
          1,
        )
          .filter((row) => row.routeAtRun === 'investigate-isolated')
          .map((row) => [row.providerId, row]),
      );
    const binding = {
      schemaVersion: sourceCommit === undefined ? 1 : 2,
      ...(sourceCommit === undefined ? {} : { sourceCommit }),
      ...(pilot && { workflowRun: pilot.workflowRun }),
      runId: result.runId,
      finishedAt: new Date(result.collection.finishedAt).toISOString(),
      reportSha256: sha256(report),
      graphs: [],
    };
    const contents = new Map();
    const priors = [];
    let graphBytesTotal = 0;
    let requestCount = 0;
    for (const provider of result.collection.results.filter(
      (p) => p.disposition === 'quarantined',
    )) {
      const route = routes?.get(provider.providerId);
      if (
        pilot &&
        (!route ||
          !pilot.installed.has(provider.providerId) ||
          provider.sources.length !== 1 ||
          !collection.registry.providers.some(
            (p) => p.id === provider.providerId && p.sourceIds.length === 1,
          ))
      )
        continue;
      const rows = result.replayRequests.filter((r) => r.providerId === provider.providerId);
      if (
        rows.length > maxReplayRequestSlots ||
        rows.some(
          (r, i) => r.slot !== i || !provider.sources.some((s) => s.sourceId === r.sourceId),
        )
      )
        continue;
      const providerRequests = [];
      let nextSlot = requestCount;
      for (const source of provider.sources.filter(
        (s) => replaySourceStatus(s.status) && s.requestCount > 0,
      )) {
        const slots = rows.filter((r) => r.sourceId === source.sourceId);
        if (
          binding.graphs.length === maxGraphs ||
          slots.length !== source.requestCount ||
          requestCount + slots.length > maxReplayRequestSlots
        )
          continue;
        const requests = [];
        const graphContents = new Map();
        let graphBytes = 0;
        try {
          for (const { slot, capture } of slots) {
            const name = basename(capture?.provenancePath ?? '');
            requireFact(
              hash(capture?.sha256) &&
                /^[a-zA-Z0-9_-]+\.json$/.test(name) &&
                resolve(capture.provenancePath) ===
                  resolve(captureDirectory, 'runs', binding.runId.slice(4), name) &&
                resolve(capture.bodyPath) === resolve(captureDirectory, 'sha256', capture.sha256),
              'Missing native capture',
            );
            const sidecar = sidecarDir(binding.runId) + name;
            const room = Math.min(maxGraphBytes, maxRetainedBytes - graphBytesTotal) - graphBytes;
            const bytes = await readBounded(
              capture.provenancePath,
              Math.min(maxBindingBytes, room),
            );
            const body = bodyPath(capture.sha256);
            const maxBody = room - bytes.length;
            const payload =
              contents.get(body) ??
              graphContents.get(body) ??
              (await readBounded(capture.bodyPath, maxBody));
            requireFact(
              payload.length <= maxBody && sha256(payload) === capture.sha256,
              'Replay body differs',
            );
            const r = {
              slot,
              sidecar,
              sidecarSha256: sha256(bytes),
              sidecarBytes: bytes.length,
              bodySha256: capture.sha256,
              bodyBytes: payload.length,
            };
            const native = checkNative(bytes, binding, r, source);
            if (pilot)
              requireFact(
                native.status === 200 &&
                  native.sha256 === route.captureReference &&
                  incidentRequestUrl(native.finalUrl) &&
                  source.diagnostics[0]?.evidence.some(
                    (e) =>
                      e.captureHash === native.sha256 &&
                      e.sourceId === source.sourceId &&
                      e.runId === binding.runId &&
                      e.url === native.finalUrl,
                  ),
                'Capture does not match the isolated parser failure',
              );
            graphBytes += bytes.length + payload.length;
            graphContents.set(sidecar, bytes);
            graphContents.set(body, payload);
            requests.push(r);
          }
        } catch {
          // Invalid or oversized graphs consume none of the retained budget.
          continue;
        }
        for (const [path, bytes] of graphContents) contents.set(path, bytes);
        graphBytesTotal += graphBytes;
        requestCount += requests.length;
        providerRequests.push(...requests);
        const graph = {
          providerId: provider.providerId,
          sourceId: source.sourceId,
          adapterVersion: source.adapterVersion,
          requests,
        };
        binding.graphs.push(graph);
        if (binding.schemaVersion === 2)
          priors.push({ graph, graphBytes, previous: slots[0].previous });
      }
      // Keep interleaving within the provider, but retain the original run-wide slot namespace.
      for (const request of providerRequests.sort((a, b) => a.slot - b.slot))
        request.slot = nextSlot++;
    }
    // Admit every eligible native graph first. A prior that does not fit leaves
    // just its own handoff unavailable and cannot spend another graph's budget.
    for (const { graph, graphBytes, previous } of priors) {
      if (previous === null) graph.prior = null;
      else if (previous !== undefined) {
        const bytes = Buffer.from(JSON.stringify(previous));
        if (bytes.length > Math.min(maxGraphBytes - graphBytes, maxRetainedBytes - graphBytesTotal))
          continue;
        const digest = sha256(bytes);
        graph.prior = { sha256: digest, size: bytes.length };
        contents.set(priorPath(digest), bytes);
        graphBytesTotal += bytes.length;
      }
    }
    if (pilot) binding.graphs = binding.graphs.filter((graph) => Object.hasOwn(graph, 'prior'));
    checkBinding(binding);
    boundReport(binding, report);
    return { binding, contents };
  } catch {
    return null;
  }
}

const filesByPath = (checkpoint) => new Map(checkpoint.manifest.files.map((f) => [f.path, f]));
const matches = (actual, expected) =>
  actual?.sha256 === expected.sha256 && actual.size === expected.size;
const active = (finishedAt, now) => now >= finishedAt && now - finishedAt <= ttl;
const metadataDescriptor = (entry, max) =>
  entry && entry.size <= max && entry.object.decodedSize <= max;

function payloadWireBytes(files, entries) {
  const packs = new Map();
  for (const [p, entry] of entries) {
    const file = files.get(p);
    requireFact(matches(file, entry), 'Replay file descriptor differs');
    packs.set(file.object.key, file.object);
  }
  requireFact(
    packs.size <= maxGraphs &&
      [...packs.values()].reduce((n, p) => n + p.decodedSize, 0) <= maxPackBytes,
    'Replay decoded pack bound exceeded',
  );
  return [...packs.values()].reduce((n, p) => n + p.size, 0);
}

/** Restore current committed inputs only. The caller supplies a local store and private scratch. */
export async function readFailedReplayInputs({
  store,
  scratch,
  runId,
  now,
  manifestSha256,
  budget,
}) {
  requireFact(
    run(runId) &&
      instant(now) &&
      hash(manifestSha256) &&
      budget instanceof TransferBudget &&
      budget.attempts === 0 &&
      budget.maxBytes <= maxReadBytes,
    'Exact replay authority and fresh bounded budget required',
  );
  const reader = { get: store.get.bind(store) };
  const latest = await readLatestObjects(reader, { budget });
  requireFact(latest?.pointer.manifest.sha256 === manifestSha256, 'Replay authority changed');
  const files = filesByPath(latest);
  const path = bindingPath(runId),
    report = reportPath(runId);
  if (!files.has(path)) return null;
  requireFact(
    metadataDescriptor(files.get(path), maxBindingBytes) &&
      metadataDescriptor(files.get(report), MAX_FAILURE_REPORT_BYTES),
    'Replay metadata exceeds read bounds',
  );
  const temp = await mkdtemp(join(scratch, 'failed-replay-read-'));
  try {
    const restore = (root, paths) =>
      restoreObjectPaths({
        store: reader,
        root,
        latest,
        paths,
        budget,
        validateMaster: () => {
          throw Error('Replay cannot restore a master');
        },
      });
    await restore(join(temp, 'binding'), [path]);
    const binding = JSON.parse(await readFile(join(temp, 'binding', path)));
    const { entries } = checkBinding(binding);
    requireFact(
      binding.runId === runId && files.get(report).sha256 === binding.reportSha256,
      'Replay report pin differs',
    );
    await restore(join(temp, 'report'), [report]);
    const evidence = boundReport(binding, await readFile(join(temp, 'report', report)));
    if (!active(Date.parse(binding.finishedAt), Date.parse(now))) return null;
    // Reserve space for the final pointer check before reading the bodies.
    budget.preflight(objectPointerReadLimit + payloadWireBytes(files, entries));
    const payloadRoot = join(temp, 'payload');
    await restore(payloadRoot, [...entries.keys()]);
    const contents = new Map();
    for (const p of entries.keys()) contents.set(p, await readFile(join(payloadRoot, p)));
    const previousBySource = new Map();
    for (const [i, graph] of binding.graphs.entries()) {
      for (const r of graph.requests)
        checkNative(contents.get(r.sidecar), binding, r, evidence.sources[i]);
      if (Object.hasOwn(graph, 'prior')) {
        const prior =
          graph.prior === null ? null : JSON.parse(contents.get(priorPath(graph.prior.sha256)));
        requireFact(
          graph.prior === null || (prior && typeof prior === 'object' && !Array.isArray(prior)),
          'Invalid replay prior payload',
        );
        previousBySource.set(`${graph.providerId}/${graph.sourceId}`, prior);
      }
    }
    const final = await readLatestObjects(reader, { budget });
    requireFact(
      final?.etag === latest.etag && final.pointer.manifest.sha256 === manifestSha256,
      'Replay authority changed',
    );
    return { binding, contents, report: evidence.report, previousBySource };
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

/**
 * The caller first applies stock retention to its isolated root and supplies those
 * removals. Optional staging never modifies that root. A pointer PUT failure stops
 * the run; storage may already have committed the new authority.
 */
export async function saveOfflineReplayCheckpoint({
  store,
  root,
  base,
  sourceCommit,
  validateMaster,
  removePaths = [],
  now,
  budget,
  bootstrap = false,
  compressManifest = false,
  maxNewObjects = objectPolicy.maxNewObjects,
  indexRecovery = false,
  reclaimHeadroom,
  scratch,
  sealed,
}) {
  const args = {
    store,
    root,
    base,
    sourceCommit,
    validateMaster,
    removePaths,
    now,
    budget,
    bootstrap,
    compressManifest,
    maxNewObjects,
    checkpointId: randomUUID(),
  };
  const prior = base ? filesByPath(base) : new Map();
  // A bundle can only be introduced alongside its original report, never backfilled
  // after a stock-only save (including fallback and rollback).
  const runId = sealed?.binding?.runId;
  const freshRunId = run(runId) && !prior.has(reportPath(runId)) ? runId : null;
  // Leave the routine GC path its full cold-maintenance allowance. GC-enabled
  // qualification only seals fresh graphs: optional carry must not spend stock GETs.
  const reserve = indexRecovery
    ? 96 * MiB + objectPointerReadLimit
    : objectPointerReadLimit + (base?.pointer.manifest.size ?? 4096);
  let temp,
    saved,
    graphs = 0,
    triedOptional = false,
    replayFallback = false,
    replayCleanupFailed = false;
  async function prepareOptional(ordinary) {
    triedOptional = true;
    if (indexRecovery && !freshRunId) return null;
    const original = filesByPath(ordinary);
    try {
      budget.preflight(reserve);
      temp = await mkdtemp(join(scratch, 'failed-replay-write-'));
      const master = JSON.parse(await readFile(join(root, 'data/master.json')));
      const eligible = master.runs
        .filter(
          (r) =>
            run(r.runId) &&
            active(Date.parse(r.finishedAt), Date.parse(now)) &&
            original.has(reportPath(r.runId)) &&
            r.results.some((p) => p.disposition === 'quarantined') &&
            (r.runId === freshRunId || (!indexRecovery && prior.has(bindingPath(r.runId)))),
        )
        .reverse()
        .slice(0, maxGraphs);
      const additions = new Map(),
        keep = new Set();
      const selected = [];
      let decoded = 0;
      for (const r of eligible) {
        const path = bindingPath(r.runId),
          fresh = freshRunId === r.runId;
        let binding;
        if (fresh) binding = sealed.binding;
        else {
          const descriptor = prior.get(path);
          requireFact(
            metadataDescriptor(descriptor, maxBindingBytes),
            'Replay binding exceeds carry bound',
          );
          budget.preflight(reserve + descriptor.object.size);
          const staged = join(temp, basename(path));
          await restoreObjectPaths({
            store,
            root: staged,
            latest: base,
            paths: [path],
            budget,
            validateMaster,
            diskCache: false,
          });
          binding = JSON.parse(await readFile(join(staged, path)));
        }
        const closure = checkBinding(binding);
        requireFact(
          binding.runId === r.runId &&
            Date.parse(binding.finishedAt) === Date.parse(r.finishedAt) &&
            original.get(reportPath(r.runId)).sha256 === binding.reportSha256,
          'Replay carry report pin differs',
        );
        if (
          graphs + binding.graphs.length > maxGraphs ||
          decoded + closure.total > maxRetainedBytes
        )
          continue;
        if (fresh) {
          const bytes = Buffer.from(JSON.stringify(binding));
          requireFact(
            bytes.length <= maxBindingBytes && !original.has(path),
            'Replay binding exceeds write bound',
          );
          requireFact(
            binding.schemaVersion === 1 || binding.sourceCommit === sourceCommit,
            'Replay binding source commit differs',
          );
          const { sources } = boundReport(
            binding,
            await readBounded(join(root, reportPath(r.runId)), MAX_FAILURE_REPORT_BYTES),
          );
          for (const [i, graph] of binding.graphs.entries())
            for (const request of graph.requests) {
              const native = sealed.contents.get(request.sidecar);
              requireFact(
                Buffer.isBuffer(native) &&
                  native.length === request.sidecarBytes &&
                  sha256(native) === request.sidecarSha256,
                'Replay sidecar differs from sealed slot',
              );
              checkNative(native, binding, request, sources[i]);
            }
          additions.set(path, bytes);
        }
        for (const [p, pin] of closure.entries) {
          if (original.has(p))
            requireFact(matches(original.get(p), pin), 'Replay conflicts with ordinary evidence');
          else if (matches(prior.get(p), pin)) keep.add(p);
          else {
            const content = fresh && sealed.contents.get(p);
            requireFact(
              Buffer.isBuffer(content) &&
                content.length === pin.size &&
                sha256(content) === pin.sha256,
              'Replay closure is unavailable',
            );
            additions.set(p, content);
          }
        }
        if (!fresh) keep.add(path);
        selected.push(closure.entries);
        graphs += binding.graphs.length;
        decoded += closure.total;
      }
      if (graphs) {
        const overlay = join(temp, 'overlay');
        // Qualification scratch is on the same filesystem. A failed link falls
        // back to stock instead of copying a weekly master into a second tree.
        for (const { path } of ordinary.local) {
          await mkdir(dirname(join(overlay, path)), { recursive: true, mode: 0o700 });
          await link(join(root, path), join(overlay, path));
        }
        for (const [p, bytes] of additions) {
          await mkdir(dirname(join(overlay, p)), { recursive: true, mode: 0o700 });
          await writeFile(join(overlay, p), bytes, { flag: 'wx', mode: 0o600 });
        }
        const enhanced = {
          ...args,
          root: overlay,
          removePaths: removePaths.filter((p) => !keep.has(p) && !additions.has(p)),
        };
        const plan = await prepareObjectCheckpoint(enhanced);
        const proposed = filesByPath(plan);
        for (const [p, f] of original)
          requireFact(matches(proposed.get(p), f), 'Optional replay changed ordinary evidence');
        for (const entries of selected) payloadWireBytes(proposed, entries);
        budget.preflight(reserve);
        return { plan, root: overlay };
      }
    } catch {
      replayFallback = true;
    }
    return null;
  }
  try {
    saved = await saveObjectCheckpoint({
      ...args,
      indexRecovery,
      reclaimHeadroom,
      prepareOptional,
    });
  } finally {
    if (temp)
      await rm(temp, { recursive: true, force: true }).catch(() => {
        replayCleanupFailed = true;
      });
  }
  const { usedOptional, ...checkpoint } = saved;
  return {
    ...checkpoint,
    replayGraphs: usedOptional ? graphs : 0,
    replayFallback:
      replayFallback || (!usedOptional && (graphs > 0 || (!triedOptional && !!sealed))),
    replayCleanupFailed,
  };
}
