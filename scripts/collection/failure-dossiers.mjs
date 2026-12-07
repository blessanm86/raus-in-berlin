import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { inspectFailureCapture } from '../../apps/event-collector/dist/collector/failure-capture.js';
import { readDetailedCollection } from '../../apps/event-collector/dist/collector/report.js';
import { generatedProviders } from '../../apps/event-collector/dist/generated-venues/index.js';
import { presence } from '../../apps/event-collector/dist/sources/coverage.js';
import { stableJson, summarizeRun } from '../../apps/event-collector/dist/storage/master.js';
import { sha256 } from '../checkpoints/store.mjs';
import { restoreObjectPaths } from '../checkpoints/objects.mjs';
import { reportPath } from './object-paths.mjs';
import { firstIncidentFailure } from './incident-evidence.mjs';

const MiB = 1024 ** 2;
const maxDossierBytes = 128 * 1024;
const captureRoot = '.local/event-collector/captures/sha256';
const limitText = (text, max = 256) =>
  text && text.length > max ? `${text.slice(0, max)}…` : text;
const hash = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const evidenceFrom = function* (source, reasons = []) {
  const belongs = (ref) =>
    ref.sourceId === source.sourceId && ref.runId === source.runId && hash(ref.captureHash);
  for (const d of [...reasons, ...source.diagnostics]) yield* d.evidence.filter(belongs);
  for (const p of source.partitions) yield* p.terminationEvidence.filter(belongs);
  yield* source.scopeEvidence.filter(belongs);
  for (const o of source.observations) yield* o.evidence.filter(belongs);
};
const diagnostics = (items) => ({
  count: items.length,
  sample: items.slice(0, 12).map((d) => ({
    code: limitText(d.code, 96),
    message: limitText(d.message),
    evidenceCount: d.evidence.length,
  })),
});
const ratios = (observations) =>
  observations.length
    ? Object.fromEntries(
        Object.entries(presence(observations)).map(([field, count]) => [
          field,
          count / observations.length,
        ]),
      )
    : null;

async function adapterPath(providerId) {
  const generated = generatedProviders.find((p) => p.providerId === providerId && p.active);
  if (generated)
    return `apps/event-collector/src/generated-venues/${generated.slug}/${generated.version}/parser.mjs`;
  if (!/^provider:[a-z0-9-]+$/.test(providerId)) return null;
  const path = `apps/event-collector/src/venues/${providerId.slice(9)}/adapter.ts`;
  return (await stat(new URL(`../../${path}`, import.meta.url)).then(
    (s) => s.isFile(),
    () => false,
  ))
    ? path
    : null;
}

function captureDiff(before, after) {
  if (before.captureHash === after.captureHash) return { status: 'identical' };
  const from = before.inspection,
    to = after.inspection;
  if (from?.text === undefined || to?.text === undefined) return { status: 'unavailable' };
  let start = 0,
    suffix = 0;
  while (start < Math.min(from.text.length, to.text.length) && from.text[start] === to.text[start])
    start++;
  while (
    suffix < Math.min(from.text.length, to.text.length) - start &&
    from.text.at(-1 - suffix) === to.text.at(-1 - suffix)
  )
    suffix++;
  const changes =
    from.structure &&
    to.structure &&
    [...new Set([...from.structure.keys(), ...to.structure.keys()])].flatMap((path) => {
      const before = from.structure.get(path) ?? 0,
        after = to.structure.get(path) ?? 0;
      return before === after ? [] : [{ path, before, after }];
    });
  return {
    status: 'compared',
    sampled: from.truncated || to.truncated,
    structure: changes ? { count: changes.length, sample: changes.slice(0, 16) } : null,
    text: {
      offset: start,
      before: limitText(from.text.slice(start, from.text.length - suffix), 512),
      after: limitText(to.text.slice(start, to.text.length - suffix), 512),
    },
  };
}

/** Private run output only. No report paths are added to checkpoint retention and
 * optional GETs use the remaining collection budget, after checkpoint save/GC. */
export async function writeFailureDossiers({
  root,
  directory,
  collection,
  history,
  master,
  checkpoint,
  store,
  budget,
  validateMaster,
  failedRequests,
}) {
  const rejected = collection.results.filter((p) => p.disposition !== 'accepted');
  const keys = new Map();
  if (!rejected.length) return keys;
  await mkdir(directory, { mode: 0o700 });
  const files = new Map(checkpoint.manifest.files.map((file) => [file.path, file]));
  const readCounts = { bytes: 0, attempts: 0, failed: false };

  async function describeCapture(ref, hints) {
    const path = `${captureRoot}/${ref.captureHash}`;
    const output = {
      captureHash: ref.captureHash,
      runId: ref.runId,
      url: limitText(ref.url, 2048),
      locator: limitText(ref.locator),
      excerpt: limitText(ref.excerpt),
    };
    const file = files.get(path);
    if (!file) return { ...output, status: 'not-retained' };
    if (file.size > 5 * MiB) return { ...output, status: 'size-limit' };
    try {
      if (
        !(await stat(join(root, path)).then(
          (s) => s.isFile(),
          () => false,
        ))
      ) {
        if (readCounts.failed) return { ...output, status: 'unavailable' };
        if (readCounts.attempts >= 12 || readCounts.bytes + file.object.size > 4 * MiB)
          return { ...output, status: 'transfer-limit' };
        if (budget.reservedBytes + file.object.size > budget.maxBytes)
          return { ...output, status: 'transfer-limit' };
        readCounts.attempts++;
        readCounts.bytes += file.object.size;
        try {
          await restoreObjectPaths({
            store,
            root,
            latest: checkpoint,
            paths: [path],
            validateMaster,
            budget,
            createRoot: false,
          });
        } catch {
          readCounts.failed = true;
          return { ...output, status: 'unavailable' };
        }
      }
      const bytes = await readFile(join(root, path));
      if (bytes.length !== file.size || sha256(bytes) !== ref.captureHash)
        return { ...output, status: 'unavailable' };
      const inspection = inspectFailureCapture(bytes, hints);
      return {
        ...output,
        status: 'verified',
        bytes: bytes.length,
        format: inspection.format,
        sampled: inspection.truncated ?? false,
        htmlContext: inspection.snippets ?? [],
        ...(inspection.preview && !inspection.snippets?.length
          ? { bodyPreview: inspection.preview }
          : {}),
        inspection,
      };
    } catch {
      return { ...output, status: 'unavailable' };
    }
  }

  const runs = master.runs
    .slice()
    .reverse()
    .filter((run) => run.runId !== collection.runId && files.has(reportPath(run.runId)));
  async function sourceDossier(provider, source, firstFailure) {
    const { sourceId } = source;
    const refs = new Map();
    const hints = new Map();
    const evidence = [...evidenceFrom(source, provider.reasons)];
    if (firstFailure.sourceId === sourceId && firstFailure.url && firstFailure.captureHash) {
      const ref = evidence.find((row) => row.captureHash === firstFailure.captureHash) ?? {
        url: firstFailure.url,
        captureHash: firstFailure.captureHash,
        runId: source.runId,
        locator: 'failed-request',
        excerpt: null,
      };
      refs.set(ref.url, ref);
    }
    for (const ref of evidence) {
      if (!refs.has(ref.url) && refs.size < 2) refs.set(ref.url, ref);
      if (
        refs.get(ref.url)?.captureHash !== ref.captureHash ||
        (!ref.excerpt && !/[.#\[]/.test(ref.locator))
      )
        continue;
      const selected = hints.get(ref.url) ?? [];
      if (selected.length < 6)
        selected.push({ locator: limitText(ref.locator), excerpt: limitText(ref.excerpt) });
      hints.set(ref.url, selected);
    }
    let fieldBaseline = null;
    const good = new Map();
    const candidates = runs.filter((run) =>
      run.results.some(
        (p) =>
          p.providerId === provider.providerId &&
          p.disposition === 'accepted' &&
          p.sources.some((s) => s.sourceId === sourceId),
      ),
    );
    for (const run of candidates.slice(0, 8)) {
      if (files.get(reportPath(run.runId)).size > 16 * MiB) continue;
      const report = await readDetailedCollection(join(root, 'data/runs'), run.runId).catch(
        () => null,
      );
      if (!report || stableJson(summarizeRun(report)) !== stableJson(run)) continue;
      const before = report.results
        .find((p) => p.providerId === provider.providerId && p.disposition === 'accepted')
        ?.sources.find((s) => s.sourceId === sourceId);
      if (!before) continue;
      if (!fieldBaseline && before.requestedScope.kind === source.requestedScope.kind)
        fieldBaseline = {
          runId: run.runId,
          scope: before.requestedScope,
          adapterVersion: before.adapterVersion,
          records: before.observations.length,
          presence: ratios(before.observations),
        };
      for (const ref of evidenceFrom(before)) {
        if (!refs.has(ref.url) || !files.has(`${captureRoot}/${ref.captureHash}`)) continue;
        const match = good.get(ref.url);
        if (
          !match ||
          (match.runId === ref.runId &&
            match.captureHash === ref.captureHash &&
            !match.excerpt &&
            !/[.#\[]/.test(match.locator) &&
            (ref.excerpt || /[.#\[]/.test(ref.locator)))
        )
          good.set(ref.url, ref);
      }
      if (fieldBaseline && good.size === refs.size) break;
    }
    const pairs = [];
    for (const [url, ref] of refs) {
      const prior = good.get(url);
      const annotations = hints.get(url) ?? [];
      if (prior)
        annotations.push({ locator: limitText(prior.locator), excerpt: limitText(prior.excerpt) });
      const after = await describeCapture(ref, annotations);
      const before = prior && (await describeCapture(prior, annotations));
      const diff = before
        ? captureDiff(before, after)
        : { status: 'no-retained-same-url-baseline' };
      delete after.inspection;
      if (before) delete before.inspection;
      pairs.push({ failing: after, lastGood: before ?? null, diff });
    }
    const current = ratios(source.observations),
      prior = fieldBaseline?.presence;
    return {
      sourceId,
      adapterVersion: source.adapterVersion,
      status: source.status,
      scope: source.requestedScope,
      diagnostics: diagnostics(source.diagnostics),
      terminationReasons: source.partitions.length
        ? [...new Set(source.partitions.map((p) => p.termination))]
        : ['unknown'],
      fieldPresence: {
        records: source.observations.length,
        current,
        baseline: fieldBaseline,
        delta:
          current && prior
            ? Object.fromEntries(
                Object.keys(current).map((field) => [field, current[field] - prior[field]]),
              )
            : null,
      },
      captures: pairs,
      ...(!pairs.length ? { captureStatus: 'no-reported-evidence' } : {}),
    };
  }

  for (const provider of rejected) {
    const { providerId } = provider;
    const key = sha256(JSON.stringify([collection.runId, providerId]));
    const definition = collection.registry.providers.find((p) => p.id === providerId);
    const adapter = {
      path: await adapterPath(providerId),
      sourceCommit: checkpoint.manifest.sourceCommit,
      versions: definition.sourceIds.slice(0, 16).map((sourceId) => ({
        sourceId: limitText(sourceId, 128),
        version: limitText(
          collection.registry.sources.find((s) => s.id === sourceId).adapterVersion,
          96,
        ),
      })),
    };
    const historyRows = history.runs
      .flatMap((run) =>
        run.providers
          .filter((p) => p.providerId === providerId)
          .map((row) => ({ runId: run.runId, finishedAt: run.finishedAt, ...row })),
      )
      .slice(-8);
    const lastGood = master.runs.findLast(
      (run) =>
        run.runId !== collection.runId &&
        run.results.some((p) => p.providerId === providerId && p.disposition === 'accepted'),
    );
    const lastGoodSources = lastGood?.results.find((p) => p.providerId === providerId).sources;
    const firstFailure = firstIncidentFailure(provider, failedRequests?.get(providerId));
    const dossier = {
      schemaVersion: 1,
      key,
      runId: collection.runId,
      reportPath: reportPath(collection.runId),
      providerId,
      checkpointManifestSha256: checkpoint.pointer.manifest.sha256,
      disposition: provider.disposition,
      firstFailure,
      ...(lastGoodSources && {
        lastGood: {
          runId: lastGood.runId,
          records: lastGoodSources.reduce((sum, source) => sum + source.observationCount, 0),
          requests: lastGoodSources.reduce((sum, source) => sum + source.requestCount, 0),
        },
      }),
      diagnostics: diagnostics(provider.reasons),
      adapter,
      historyRowCount: historyRows.length,
      history: historyRows,
      sourceCount: provider.sources.length,
      sources: [],
    };
    while (
      Buffer.byteLength(JSON.stringify(dossier)) + 1 > maxDossierBytes &&
      dossier.history.length
    )
      dossier.history.shift();
    for (const source of provider.sources.slice(0, 16)) {
      dossier.sources.push(await sourceDossier(provider, source, firstFailure));
      if (Buffer.byteLength(JSON.stringify(dossier)) + 1 > maxDossierBytes) {
        dossier.sources.pop();
        break;
      }
    }
    const bytes = `${JSON.stringify(dossier)}\n`;
    const path = join(directory, key);
    await writeFile(`${path}.tmp`, bytes, { flag: 'wx', mode: 0o600 });
    await rename(`${path}.tmp`, `${path}.json`);
    keys.set(providerId, key);
  }
  return keys;
}
