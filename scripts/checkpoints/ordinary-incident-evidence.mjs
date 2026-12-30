import { gunzipSync } from 'node:zlib';
import { selectSourceBaselineRun } from '../../apps/event-collector/dist/collector/baseline-review.js';
import { DetailedReportSchema } from '../../apps/event-collector/dist/collector/report.js';
import { venueResponseLimit } from '../../apps/event-collector/dist/maintenance/venue-response-limit.js';
import {
  ReadableMasterSchema,
  stableJson,
  summarizeRun,
} from '../../apps/event-collector/dist/storage/master.js';
import { reportPath } from '../collection/object-paths.mjs';
import { checkNativeResponse } from './current-native-evidence.mjs';
import {
  objectPointerReadLimit,
  objectPolicy,
  readLatestObjects,
  readObjectManifest,
  TransferBudget,
} from './objects.mjs';
import {
  captureRoot,
  one,
  recoveryBytes,
  recoveryDecodedBytes,
  recoveryObjects,
  recoverySidecars,
  requireFact,
  selectReportSource,
  sourceEvidence,
} from './retained-evidence.mjs';
import { sha256 } from './store.mjs';

const withinRetention = (createdAt, now) =>
  createdAt <= now &&
  Date.parse(now) - Date.parse(createdAt) <= objectPolicy.recoveryDays * 86400000;
const hash = (v) => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
const inventory = (m) => new Map(m.files.map((f) => [f.path, f]));

async function nativeGraph(files, read, report, ids, optional = false) {
  const { provider, source } = selectReportSource(report, ids);
  if (optional && (provider.sources.length !== 1 || source.requestCount !== 1)) return null;
  const { sourceId, runId, providerId } = ids;
  const definition = report.collection.registry.providers.find((p) => p.id === providerId);
  const adapter = report.collection.registry.sources.find((s) => s.id === sourceId);
  const refs = sourceEvidence(source);
  const [ref] = refs;
  const visits = new Set(source.partitions.flatMap((p) => p.visitedUrls));
  requireFact(
    provider.sources.length === 1 &&
      definition?.sourceIds.length === 1 &&
      definition.sourceIds[0] === sourceId &&
      adapter?.adapterVersion === source.adapterVersion &&
      source.requestCount === 1 &&
      visits.size === 1 &&
      visits.has(ref?.url) &&
      hash(ref?.captureHash) &&
      refs.every(
        (e) =>
          e.sourceId === sourceId &&
          e.runId === runId &&
          e.url === ref.url &&
          e.captureHash === ref.captureHash,
      ) &&
      adapter.allowedHosts.includes(URL.parse(ref.url)?.hostname),
    'Report does not identify one complete native request',
  );
  const bodyEntry = files.get(`${captureRoot}/sha256/${ref.captureHash}`);
  const prefix = `${captureRoot}/runs/${runId.slice(4)}/`;
  const sidecars = [...files.values()].filter((f) => f.path.startsWith(prefix));
  if (optional && (!bodyEntry || !sidecars.length)) return null;
  requireFact(
    bodyEntry?.size > 0 &&
      bodyEntry.size <= venueResponseLimit(sourceId) &&
      sidecars.length > 0 &&
      sidecars.length <= recoverySidecars &&
      sidecars.every((f) => f.size <= 64 * 1024),
    'Native evidence is absent or exceeds recovery bounds',
  );
  const matches = [];
  for (const entry of sidecars) {
    const native = JSON.parse(await read(entry));
    requireFact(
      native?.runId === runId &&
        hash(native.sha256) &&
        typeof native.requestedUrl === 'string' &&
        typeof native.finalUrl === 'string',
      'Invalid native sidecar in the pinned run',
    );
    if (native.requestedUrl === ref.url || native.finalUrl === ref.url) matches.push(native);
  }
  const native = one(matches, () => true, 'Unique native sidecar required');
  requireFact(
    native.requestedUrl === ref.url &&
      native.finalUrl === ref.url &&
      native.sha256 === ref.captureHash &&
      native.status === 200 &&
      native.attempts === 1,
    'Native sidecar does not identify the direct successful response',
  );
  checkNativeResponse(native, bodyEntry, source, report);
  return { native, body: Buffer.from(await read(bodyEntry)), outcome: source, report: provider };
}

/** Historical evidence only. Use readIncidentHandoff to check current routing before author access. */
export async function readOrdinaryIncidentEvidence({
  store,
  origin,
  now,
  budget,
  providerId,
  sourceId,
}) {
  requireFact(
    typeof origin?.runId === 'string' &&
      /^run:[a-zA-Z0-9_-]{1,128}$/.test(origin.runId) &&
      typeof origin.headSha === 'string' &&
      /^[a-f0-9]{40}$/.test(origin.headSha) &&
      hash(origin.manifestSha256) &&
      typeof now === 'string' &&
      Number.isFinite(Date.parse(now)) &&
      new Date(now).toISOString() === now &&
      budget instanceof TransferBudget &&
      budget.attempts === 0 &&
      budget.maxBytes <= recoveryBytes,
    'Pinned incident checkpoint and fresh bounded budget required',
  );
  const reader = Object.freeze({ get: store.get.bind(store) });
  const latest = await readLatestObjects(reader, { budget, diskCache: false });
  requireFact(latest?.manifest.createdAt <= now, 'Current checkpoint authority is unavailable');
  const load = async (ref) => {
    requireFact(withinRetention(ref.createdAt, now), 'Incident checkpoint expired');
    budget.preflight(objectPointerReadLimit + ref.manifest.size);
    const m = await readObjectManifest(reader, ref.manifest, budget, false);
    requireFact(
      m.createdAt === ref.createdAt && m.sequence < latest.manifest.sequence,
      'Retained checkpoint identity differs',
    );
    return m;
  };
  const committed =
    latest.pointer.manifest.sha256 === origin.manifestSha256
      ? latest.manifest
      : await load(
          one(
            latest.manifest.retained,
            (r) => r.manifest.sha256 === origin.manifestSha256,
            'Incident checkpoint is not under current retention authority',
          ),
        );
  requireFact(
    withinRetention(committed.createdAt, now) && committed.sourceCommit === origin.headSha,
    'Incident checkpoint source commit or retention differs',
  );
  const ref = committed.retained[0];
  const base = await load(
    one(
      latest.manifest.retained,
      (r) =>
        ref && stableJson(ref.manifest) === stableJson(r.manifest) && ref.createdAt === r.createdAt,
      'Immediate predecessor is not under current retention authority',
    ),
  );
  const files = inventory(committed),
    before = inventory(base),
    path = reportPath(origin.runId);
  requireFact(
    base.sequence + 1 === committed.sequence && files.has(path) && !before.has(path),
    'Pinned checkpoint did not first commit this incident',
  );

  // Keep raw evidence private and in memory. The master is one authenticated standalone
  // object with its own format bound; it does not occupy the capture pack cache.
  const packs = new Map();
  let decodedBytes = 0;
  const read = async (entry) => {
    requireFact(entry, 'Selected checkpoint entry is missing');
    const d = entry.object;
    const master = entry.path === 'data/master.json';
    let pack = packs.get(d.key);
    if (!pack) {
      if (!master) {
        decodedBytes += d.decodedSize;
        requireFact(
          packs.size < recoveryObjects && decodedBytes <= recoveryDecodedBytes,
          'Evidence pack count or decoded size exceeds bound',
        );
      }
      budget.preflight(objectPointerReadLimit + d.size);
      const object = await budget.get(reader, d.key, d.size, { useCache: false });
      requireFact(
        object?.bytes.length === d.size && sha256(object.bytes) === d.sha256,
        'Evidence object does not match checkpoint',
      );
      pack = gunzipSync(object.bytes, { maxOutputLength: Math.max(1, d.decodedSize) });
      if (!master) packs.set(d.key, pack);
    }
    requireFact(pack.length === d.decodedSize, 'Evidence object decoded size differs');
    const bytes = pack.subarray(entry.offset, entry.offset + entry.size);
    requireFact(
      bytes.length === entry.size && sha256(bytes) === entry.sha256,
      'Evidence file does not match checkpoint',
    );
    return bytes;
  };
  const ids = { providerId, sourceId, runId: origin.runId };
  const report = DetailedReportSchema.parse(JSON.parse(await read(files.get(path))));
  const { provider, source } = selectReportSource(report, ids);
  const { startedAt, finishedAt } = report.collection;
  requireFact(
    base.createdAt <= startedAt &&
      startedAt <= finishedAt &&
      finishedAt <= committed.createdAt &&
      provider.disposition === 'quarantined' &&
      ['failed', 'partial'].includes(source.status) &&
      source.startedAt === startedAt &&
      source.finishedAt <= finishedAt &&
      stableJson(source.requestedScope) === stableJson(provider.requestedScope),
    'Incident report does not match the committed collection interval',
  );
  const { runs } = ReadableMasterSchema.parse(
    JSON.parse(await read(before.get('data/master.json'))),
  );
  requireFact(
    runs.every((r) => r.runId !== origin.runId && r.finishedAt <= startedAt),
    'Predecessor is not a pre-run master',
  );
  const prior = selectSourceBaselineRun(
    runs.toReversed(),
    providerId,
    sourceId,
    source.adapterVersion,
    source.requestedScope,
    startedAt,
  );
  let previous = null,
    corroboration = null;
  if (prior) {
    const priorReport = DetailedReportSchema.parse(
      JSON.parse(await read(before.get(reportPath(prior.runId)))),
    );
    const priorIds = { ...ids, runId: prior.runId };
    const accepted = selectReportSource(priorReport, priorIds);
    requireFact(
      stableJson(summarizeRun(priorReport.collection)) === stableJson(prior) &&
        accepted.provider.disposition === 'accepted' &&
        accepted.source.status === 'success' &&
        accepted.source.adapterVersion === source.adapterVersion &&
        accepted.source.finishedAt <= startedAt,
      'Prior report does not match the earlier accepted baseline',
    );
    if (stableJson(accepted.source.requestedScope) === stableJson(source.requestedScope))
      previous = accepted.source;
    corroboration = await nativeGraph(before, read, priorReport, priorIds, true);
  }
  const { native, body } = await nativeGraph(files, read, report, ids);
  const final = await readLatestObjects(reader, { budget, diskCache: false });
  requireFact(
    final?.etag === latest.etag && final.pointer.manifest.sha256 === latest.pointer.manifest.sha256,
    'Incident checkpoint authority changed',
  );
  return { report, previous, native, body, corroboration };
}
