import { lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, normalize } from 'node:path';
import {
  objectLatestKey,
  objectPointerReadLimit,
  objectPrefix,
  readLatestObjects,
  restoreObjectPaths,
  TransferBudget,
} from './objects.mjs';
import {
  captureRoot,
  nativeFields,
  one,
  recoveryBytes,
  recoveryDecodedBytes,
  recoveryObjects,
  recoverySidecars,
  requireFact,
  selectReportSource,
  sourceEvidence,
} from './retained-evidence.mjs';
import { reportPath } from '../collection/object-paths.mjs';

export const currentEvidenceBounds = Object.freeze({
  maxAttempts: 1,
  maxTransferBytes: recoveryBytes,
  maxUniquePackedOrReportObjects: recoveryObjects,
  maxRunProvenanceEntriesInspected: recoverySidecars,
  maxDecodedBytes: recoveryDecodedBytes,
  storageWrites: 0,
  venueRequests: 0,
  modelCalls: 0,
  publications: 0,
});
const hash = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const positive = (value) => Number.isSafeInteger(value) && value > 0;
const pair = (url, digest) => JSON.stringify([url, digest]);
const ownKeys = (value, keys) =>
  record(value) &&
  Object.keys(value).length === keys.length &&
  keys.every((key) => Object.hasOwn(value, key));

function safeUrl(value, pagination = false) {
  if (typeof value !== 'string' || value.length > 16_384 || /[\r\n\t]/.test(value)) return false;
  try {
    const url = new URL(value);
    const secretKey = pagination
      ? /token|secret|password|signature|api.?key|authorization|cookie/i
      : /^(access_token|token|api[_-]?key|authorization|password|secret|signature)$/i;
    return (
      ['https:', 'http:'].includes(url.protocol) &&
      !url.username &&
      !url.password &&
      (pagination || (url.href === value && !value.includes('#'))) &&
      ![...url.searchParams.keys()].some((key) => secretKey.test(key))
    );
  } catch {
    return false;
  }
}

export function validateCurrentEvidencePlan(plan) {
  requireFact(
    ownKeys(plan, [
      'schemaVersion',
      'currentManifestSha256',
      'sourceRunId',
      'originalReport',
      'selections',
      'bounds',
    ]) &&
      plan.schemaVersion === 1 &&
      hash(plan.currentManifestSha256) &&
      typeof plan.sourceRunId === 'string' &&
      /^run:[a-zA-Z0-9_-]{1,128}$/.test(plan.sourceRunId) &&
      ownKeys(plan.originalReport, ['path', 'sha256']) &&
      plan.originalReport.path === reportPath(plan.sourceRunId) &&
      hash(plan.originalReport.sha256) &&
      ownKeys(plan.bounds, Object.keys(currentEvidenceBounds)) &&
      Object.entries(currentEvidenceBounds).every(([key, value]) => plan.bounds[key] === value) &&
      Array.isArray(plan.selections) &&
      plan.selections.length >= 1 &&
      plan.selections.length <= 8 &&
      plan.selections.every(
        (s) =>
          ownKeys(s, ['providerId', 'sourceId', 'requestedUrl', 'responseSha256', 'exportBody']) &&
          typeof s.providerId === 'string' &&
          /^provider:[a-z0-9-]+$/.test(s.providerId) &&
          typeof s.sourceId === 'string' &&
          /^source:[a-z0-9-]+$/.test(s.sourceId) &&
          safeUrl(s.requestedUrl) &&
          hash(s.responseSha256) &&
          typeof s.exportBody === 'boolean',
      ) &&
      new Set(plan.selections.map((s) => pair(s.requestedUrl, s.responseSha256))).size ===
        plan.selections.length,
    'Exact reviewed current evidence plan required',
  );
}

async function requireFreshPath(output) {
  try {
    await lstat(output);
    requireFact(false, 'Fresh output path required');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

export async function validateCurrentEvidenceOutput(output) {
  requireFact(
    typeof output === 'string' &&
      isAbsolute(output) &&
      normalize(output) === output &&
      !output.endsWith('/'),
    'Normalized absolute output path required',
  );
  const parent = await lstat(dirname(output));
  requireFact(
    parent.isDirectory() && parent.uid === process.getuid() && (parent.mode & 0o077) === 0,
    'Owner-only output parent required',
  );
  await requireFreshPath(output);
}

function safeHeaders(headers) {
  return (
    record(headers) &&
    Object.entries(headers).every(([name, value]) => {
      if (typeof value !== 'string' || value.length > 16_384 || /[\r\n]/.test(value)) return false;
      if (name === 'x-wp-total' || name === 'x-wp-totalpages') return /^\d+$/.test(value);
      if (name !== 'link') return false;
      const targets = [...value.matchAll(/<([^>]+)>/g)];
      return targets.length > 0 && targets.every(([, url]) => safeUrl(url, true));
    })
  );
}

function exactInstant(value) {
  return (
    typeof value === 'string' &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString() === value
  );
}

export function checkNativeResponse(p, body, source, report) {
  const runtime = p.sourceRuntime;
  requireFact(
    ownKeys(p, nativeFields) &&
      safeUrl(p.finalUrl) &&
      p.bytes === body.size &&
      Number.isInteger(p.status) &&
      p.status >= 200 &&
      p.status <= 599 &&
      (p.contentType === null ||
        (typeof p.contentType === 'string' &&
          p.contentType.length <= 16_384 &&
          /^[\w!#$%&'*+.^`|~-]+\/[\w!#$%&'*+.^`|~-]+(?:[ \t]*;[^\r\n]*)?$/.test(p.contentType))) &&
      ['text/html', 'application/json', 'application/json,text/html,text/plain;q=0.9'].includes(
        p.requestAccept,
      ) &&
      safeHeaders(p.safePaginationHeaders) &&
      ownKeys(runtime, ['maxRequests', 'runTimeoutMs']) &&
      positive(runtime.maxRequests) &&
      positive(runtime.runTimeoutMs) &&
      runtime.maxRequests === report.sourceRuntime?.maxRequests &&
      runtime.runTimeoutMs === report.sourceRuntime?.runTimeoutMs &&
      positive(p.attempts) &&
      p.attempts <= source.requestCount &&
      source.requestCount <= runtime.maxRequests &&
      exactInstant(p.capturedAt) &&
      Date.parse(p.capturedAt) >= Date.parse(source.startedAt) &&
      Date.parse(p.capturedAt) <= Date.parse(source.finishedAt),
    'Selected native response metadata differs',
  );
}

function classifySources(report, runId, matches) {
  const groups = new Map();
  for (const match of matches) {
    const key = pair(match.pin.providerId, match.pin.sourceId);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(match);
  }
  return [...groups.values()].map((group) => {
    const { providerId, sourceId } = group[0].pin;
    const { source } = selectReportSource(report, { runId, providerId, sourceId });
    requireFact(
      Array.isArray(source.partitions) &&
        source.partitions.length > 0 &&
        source.partitions.every((p) => Array.isArray(p.visitedUrls)),
      'Report partition visits required',
    );
    const visits = new Set(source.partitions.flatMap((p) => p.visitedUrls));
    const evidence = sourceEvidence(source);
    const belongsToSource = (e) => e.runId === runId && e.sourceId === sourceId;
    const refs = new Set(evidence.filter(belongsToSource).map((e) => pair(e.url, e.captureHash)));
    const attempts = group.reduce((total, { provenance }) => total + provenance.attempts, 0);
    const coveredVisits = new Set();
    const coveredRefs = new Set();
    for (const { provenance: p, body } of group) {
      checkNativeResponse(p, body, source, report);
      const aliases = new Set([p.requestedUrl, p.finalUrl]);
      const matchingVisits = [...aliases].filter((url) => visits.has(url));
      const matchingRefs = [...aliases]
        .map((url) => pair(url, p.sha256))
        .filter((ref) => refs.has(ref));
      requireFact(
        matchingVisits.length > 0 && matchingRefs.length > 0,
        'Selected response lacks exact report evidence',
      );
      // A redirect can put both aliases in the report. Count it as one response.
      if (matchingVisits.length === 1) coveredVisits.add(matchingVisits[0]);
      for (const ref of matchingRefs) coveredRefs.add(ref);
    }
    requireFact(attempts <= source.requestCount, 'Selected attempts exceed source request count');
    // Keep graph claims conservative for redirects, revisits and orphaned report references.
    const full =
      attempts === source.requestCount &&
      coveredVisits.size === visits.size &&
      coveredRefs.size === refs.size &&
      group.length === visits.size &&
      evidence.every(belongsToSource);
    return {
      providerId,
      sourceId,
      coverage: full ? 'full-native-request-graph' : 'authenticated-subset',
      startedAt: source.startedAt,
      finishedAt: source.finishedAt,
      requestCount: source.requestCount,
      reportedDistinctVisits: visits.size,
      selectedResponses: group.length,
      selectedAttempts: attempts,
    };
  });
}

/** Authenticate selected native sidecars at one exact current authority and publish locally as one directory. */
export async function recoverCurrentNativeEvidence({ reader, output, plan, budget }) {
  validateCurrentEvidencePlan(plan);
  requireFact(
    budget instanceof TransferBudget && budget.maxBytes <= recoveryBytes && budget.attempts === 0,
    'Fresh bounded transfer budget required',
  );
  await validateCurrentEvidenceOutput(output);
  const manifestKey = `${objectPrefix}manifests/${plan.currentManifestSha256}.json`;
  const authorityKeys = [objectLatestKey, manifestKey, `${manifestKey}.gz`];
  const allowed = new Set(authorityKeys);
  const store = Object.freeze({
    get(key, maxBytes, options) {
      requireFact(allowed.has(key), 'Read outside reviewed current evidence selection');
      return reader.get(key, maxBytes, options);
    },
  });
  const latest = await readLatestObjects(store, { budget });
  requireFact(
    latest?.pointer.manifest.sha256 === plan.currentManifestSha256,
    'Pinned current authority differs',
  );
  const runPrefix = captureRoot + '/runs/' + plan.sourceRunId.slice(4) + '/';
  const inventory = new Map(latest.manifest.files.map((entry) => [entry.path, entry]));
  const reportEntry = inventory.get(plan.originalReport.path);
  requireFact(reportEntry?.sha256 === plan.originalReport.sha256, 'Pinned report entry required');
  const sidecars = latest.manifest.files.filter((entry) => entry.path.startsWith(runPrefix));
  requireFact(
    sidecars.length > 0 && sidecars.length <= recoverySidecars,
    'Run provenance inventory exceeds bound or is empty',
  );

  const bodies = plan.selections.map((pin) => {
    const body = inventory.get(captureRoot + '/sha256/' + pin.responseSha256);
    requireFact(body?.sha256 === pin.responseSha256, 'Pinned response entry required');
    return body;
  });
  const entries = new Set([
    reportEntry,
    ...sidecars,
    ...bodies.filter((_body, i) => plan.selections[i].exportBody),
  ]);
  const objects = new Map([...entries].map((entry) => [entry.object.key, entry.object]));
  requireFact(
    objects.size <= recoveryObjects &&
      [...objects.values()].reduce((total, d) => total + d.decodedSize, 0) <=
        recoveryDecodedBytes &&
      [...entries].reduce((total, entry) => total + entry.size, 0) <= recoveryDecodedBytes,
    'Selected object count or decoded size exceeds bound',
  );
  budget.preflight(
    objectPointerReadLimit + [...objects.values()].reduce((total, d) => total + d.size, 0),
  );
  for (const key of objects.keys()) allowed.add(key);

  const scratch = await mkdtemp(join(dirname(output), '.current-native-evidence-'));
  try {
    const restored = join(scratch, 'restore');
    await restoreObjectPaths({
      store,
      root: restored,
      latest,
      paths: [...entries].map((entry) => entry.path),
      budget,
      validateMaster: () => requireFact(false, 'Current native evidence cannot restore a master'),
    });
    const report = JSON.parse(await readFile(join(restored, reportEntry.path), 'utf8'));
    const selectedPairs = new Set(
      plan.selections.map((pin) => pair(pin.requestedUrl, pin.responseSha256)),
    );
    const native = [];
    for (const entry of sidecars) {
      const bytes = await readFile(join(restored, entry.path));
      const provenance = JSON.parse(bytes);
      requireFact(
        provenance?.runId === plan.sourceRunId &&
          hash(provenance.sha256) &&
          typeof provenance.requestedUrl === 'string' &&
          typeof provenance.finalUrl === 'string',
        'Invalid native run provenance',
      );
      if (selectedPairs.has(pair(provenance.requestedUrl, provenance.sha256)))
        native.push({ entry, bytes, provenance });
    }
    const matches = plan.selections.map((pin, i) => ({
      ...one(
        native,
        ({ provenance: p }) =>
          p.requestedUrl === pin.requestedUrl && p.sha256 === pin.responseSha256,
        'Unique native provenance required for each selected response',
      ),
      pin,
      body: bodies[i],
    }));
    const sources = classifySources(report, plan.sourceRunId, matches);
    const staged = join(scratch, 'output');
    await mkdir(staged, { mode: 0o700 });
    const responses = [];
    for (const [i, { entry, bytes, pin, body }] of matches.entries()) {
      const provenanceFile = `response-${i + 1}.provenance.json`;
      const bodyFile = pin.exportBody ? `response-${i + 1}.body` : null;
      await writeFile(join(staged, provenanceFile), bytes, { mode: 0o600 });
      if (bodyFile)
        await writeFile(join(staged, bodyFile), await readFile(join(restored, body.path)), {
          mode: 0o600,
        });
      responses.push({
        ...pin,
        provenanceFile,
        provenancePath: entry.path,
        provenanceSha256: entry.sha256,
        bodyBytes: body.size,
        bodyFile,
      });
    }

    allowed.clear();
    for (const key of authorityKeys) allowed.add(key);
    const final = await readLatestObjects(store, { budget });
    requireFact(
      final?.etag === latest.etag &&
        final?.pointer.manifest.sha256 === plan.currentManifestSha256 &&
        final.pointer.manifest.size === latest.pointer.manifest.size,
      'Authority changed during current native evidence recovery',
    );
    const receipt = {
      schemaVersion: 1,
      mode: 'current-v2-native-evidence',
      currentManifestSha256: plan.currentManifestSha256,
      checkpointId: latest.manifest.checkpointId,
      checkpointSequence: latest.manifest.sequence,
      sourceCommit: latest.manifest.sourceCommit,
      sourceRunId: plan.sourceRunId,
      originalReport: plan.originalReport,
      sources,
      responses,
      provenanceEntriesInspected: sidecars.length,
      payloadObjects: objects.size,
      transfer: budget.summary(),
      storageWrites: 0,
      venueRequests: 0,
      modelCalls: 0,
      publications: 0,
    };
    await writeFile(join(staged, 'receipt.json'), JSON.stringify(receipt, null, 2) + '\n', {
      mode: 0o600,
    });
    await requireFreshPath(output);
    await rename(staged, output);
    return receipt;
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
