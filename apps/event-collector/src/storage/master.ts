import { createHash, randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { dirname, resolve } from 'node:path';
import { mkdir, open, readFile, rename, rm, lstat } from 'node:fs/promises';
import { z } from 'zod';
import { LifecycleStateSchema } from '../events/lifecycle-state.js';
import { IdentityStateSchema } from '../events/identity.js';
import {
  EventCatalogSchema,
  CanonicalOccurrenceSchema,
  ProviderRegistrySchema,
  CollectionReportSchema,
  SourceOutcomeSchema,
  ProviderResultSchema,
  LocalDateSchema,
  RunIdSchema,
} from '@raus-in-berlin/events';

// Detailed report candidates stay outside the authoritative master.
const { observations: _observations, ...sourceSummaryFields } = SourceOutcomeSchema.shape;
export const SourceRunSummarySchema = z.strictObject({
  ...sourceSummaryFields,
  observationCount: z.number().int().nonnegative(),
});
export const ProviderRunSummarySchema = z.strictObject({
  ...ProviderResultSchema.shape,
  sources: SourceRunSummarySchema.array(),
});
export const RunSummarySchema = z
  .strictObject({ ...CollectionReportSchema.shape, results: ProviderRunSummarySchema.array() })
  .superRefine((r, ctx) => {
    const check = CollectionReportSchema.safeParse({
      ...r,
      results: r.results.map((p) => ({
        ...p,
        sources: p.sources.map(({ observationCount: _count, ...s }) => ({
          ...s,
          observations: [],
        })),
      })),
    });
    if (!check.success)
      for (const issue of check.error.issues)
        ctx.addIssue({ code: 'custom', message: issue.message, path: issue.path });
  });
export function summarizeRun(report: unknown) {
  const r = CollectionReportSchema.parse(report);
  return RunSummarySchema.parse({
    ...r,
    results: r.results.map((p) => ({
      ...p,
      sources: p.sources.map(({ observations, ...s }) => ({
        ...s,
        observationCount: observations.length,
      })),
    })),
  });
}

export const maxUpcomingCountReferenceDays = 4096;
const UpcomingCountReferenceSchema = z.strictObject({
  providerId: ProviderResultSchema.shape.providerId,
  sourceId: SourceOutcomeSchema.shape.sourceId,
  // A fingerprint binding, not a report/capture retention dependency.
  runId: RunIdSchema,
  // A scalar is a conservative count without a trustworthy persisted date distribution.
  counts: z.union([
    z
      .array(z.tuple([LocalDateSchema, z.int().positive()]))
      .max(maxUpcomingCountReferenceDays)
      .refine(
        (days) => days.every(([day], i) => i === 0 || days[i - 1]![0] < day),
        'Count days must be unique and ordered',
      ),
    z.int().nonnegative(),
  ]),
});

/** One commit boundary for domain records, routing definitions and durable run outcomes. */
export const MasterSchema = EventCatalogSchema.safeExtend({
  lifecycle: LifecycleStateSchema.optional().nonoptional({
    error: 'Lifecycle state is required; explicit migration needed for older snapshots',
  }),
  identity: IdentityStateSchema.optional().nonoptional({
    error: 'Identity state is required; explicit migration needed for older snapshots',
  }),
  revision: CanonicalOccurrenceSchema.shape.revision,
  registry: ProviderRegistrySchema,
  runs: RunSummarySchema.array(),
  upcomingCountReferences: UpcomingCountReferenceSchema.array().optional(),
}).superRefine((m, ctx) => {
  const fail = (message: string) => ctx.addIssue({ code: 'custom', message });
  if (
    stableJson(m.venues) !== stableJson(m.registry.venues) ||
    stableJson(m.locations) !== stableJson(m.registry.locations)
  )
    fail('Registry and catalog venue/location definitions must agree');
  const countPairs = new Set<string>();
  for (const ref of m.upcomingCountReferences ?? []) {
    const pair = `${ref.providerId}/${ref.sourceId}`;
    if (
      countPairs.has(pair) ||
      !m.registry.providers.some(
        (p) => p.id === ref.providerId && p.sourceIds.includes(ref.sourceId),
      )
    )
      fail('Upcoming count reference must belong to a unique registered provider/source pair');
    countPairs.add(pair);
  }
  const observations = new Map(m.sourceOccurrences.map((o) => [o.id, o]));
  const activeIds = new Set(m.occurrences.map((o) => o.id));
  const activeReferences = new Set(m.occurrences.flatMap((o) => [o.id, ...o.aliases]));
  const retiredIds = new Set(m.lifecycle.archive.map((a) => a.occurrence.id));
  const locationIds = new Set(m.locations.map((l) => l.id));
  for (const health of m.lifecycle.observations)
    if (!observations.has(health.observationId))
      fail('Health references unknown source observation');
  const revisionIds = new Set(m.revisions.map((r) => r.id));
  for (const archived of m.lifecycle.archive) {
    const occurrence = archived.occurrence;
    if (activeIds.has(occurrence.id))
      fail('Retired canonical cannot also be active; restore its archive instead');
    if (!m.identity.redirects.some((r) => r.from === occurrence.id))
      fail('Retired canonical requires a durable redirect');
    if (occurrence.sourceOccurrenceIds.some((id) => !observations.has(id)))
      fail('Retired canonical references unknown source observation');
    const sourceIds = new Set(
      occurrence.sourceOccurrenceIds.map((id) => observations.get(id)?.identity.sourceId),
    );
    if (
      occurrence.provenance.some((p) => p.evidence.some((e) => !sourceIds.has(e.sourceId))) ||
      occurrence.facts.notices.some((n) => n.evidence.some((e) => !sourceIds.has(e.sourceId)))
    )
      fail('Retired provenance references an unlinked source');
    for (const record of [occurrence]) {
      if (
        record.facts.locationIds.some((id) => !locationIds.has(id)) ||
        record.facts.notices.some(
          (n) =>
            n.priorLocationIds.some((id) => !locationIds.has(id)) ||
            (n.replacementOccurrenceId !== null &&
              !activeReferences.has(n.replacementOccurrenceId) &&
              !retiredIds.has(n.replacementOccurrenceId)),
        )
      )
        fail('Retired event has dangling location/replacement references');
    }
    for (const revision of archived.revisions) {
      if (revisionIds.has(revision.id)) fail('Duplicate active/retired revision ID');
      revisionIds.add(revision.id);
    }
  }
  const canonicals = new Set(m.occurrences.flatMap((o) => [o.id, ...o.aliases]));
  const owners = new Map(
    m.occurrences.flatMap((o) => o.sourceOccurrenceIds.map((id) => [id, o.id] as const)),
  );
  for (const a of m.identity.assignments)
    if (!observations.has(a.observationId) || owners.get(a.observationId) !== a.canonicalId)
      fail('Identity assignment disagrees with canonical membership');
  for (const r of m.identity.redirects)
    if (
      !canonicals.has(r.from) ||
      !m.occurrences.some((o) => o.id === r.to && o.aliases.includes(r.from))
    )
      fail('Canonical redirect requires retained alias on target');
  for (const o of m.identity.overrides) {
    if (
      o.kind === 'merge' &&
      (o.canonicalIds.some((id) => !canonicals.has(id)) || !canonicals.has(o.target))
    )
      fail('Reviewed merge references unknown canonical IDs');
    if (
      o.kind === 'split' &&
      (!canonicals.has(o.target) || o.observationIds.some((id) => !observations.has(id)))
    )
      fail('Reviewed split references unknown identity');
    if (o.kind === 'alias' && observations.get(o.observationId)?.identity.sourceId !== o.sourceId)
      fail('Reviewed alias references unknown source observation');
  }
  for (const claim of m.identity.claims) {
    const observation = observations.get(claim.observationId);
    if (
      !observation ||
      !observation.ticketUrls.includes(claim.ticketUrl) ||
      new URL(claim.ticketUrl).host !== claim.authority ||
      claim.evidence.sourceId !== observation.identity.sourceId ||
      !observation.evidence.some((e) => stableJson(e) === stableJson(claim.evidence))
    )
      fail('Shared performance claim references unknown source/ticket evidence');
  }
  const sources = new Set(m.registry.sources.map((s) => s.id));
  if (m.sourceOccurrences.some((s) => !sources.has(s.identity.sourceId)))
    fail('Observation references an unregistered source');
  const runs = new Set(m.runs.map((r) => r.runId));
  if (runs.size !== m.runs.length) fail('Duplicate durable run ID');
  if (
    m.lifecycle.archive.some(
      (a) => !runs.has(a.runId) || a.revisions.some((r) => !runs.has(r.runId)),
    )
  )
    fail('Retired history references unknown run');
  if (m.revisions.some((r) => !runs.has(r.runId))) fail('Revision references an unknown run');
  const evidence = [
    ...m.lifecycle.archive.flatMap((a) => [
      ...a.occurrence.provenance.flatMap((p) => p.evidence),
      ...a.occurrence.facts.notices.flatMap((n) => n.evidence),
      ...a.revisions.flatMap((r) => r.changes.flatMap((c) => c.evidence)),
    ]),
    ...m.identity.overrides.flatMap((o) => o.evidence),
    ...m.identity.claims.map((c) => c.evidence),
    ...m.sourceOccurrences.flatMap((o) => [
      ...o.evidence,
      ...o.facts.notices.flatMap((n) => n.evidence),
    ]),
    ...m.occurrences.flatMap((o) => [
      ...o.provenance.flatMap((p) => p.evidence),
      ...o.facts.notices.flatMap((n) => n.evidence),
    ]),
    ...m.revisions.flatMap((r) => r.changes.flatMap((c) => c.evidence)),
  ];
  for (const ref of evidence) {
    if (!sources.has(ref.sourceId) || !runs.has(ref.runId))
      fail('Evidence references an unknown source/run');
    const run = m.runs.find((r) => r.runId === ref.runId);
    if (run && !run.results.some((p) => p.sources.some((s) => s.sourceId === ref.sourceId)))
      fail('Evidence source was not attempted in referenced run');
  }
  for (const observation of m.sourceOccurrences)
    if (observation.lastConfirmedRunId !== null) {
      const run = m.runs.find((r) => r.runId === observation.lastConfirmedRunId);
      if (
        !run ||
        !run.results.some((p) =>
          p.sources.some((s) => s.sourceId === observation.identity.sourceId),
        )
      )
        fail('Confirmation references an unknown source/run');
    }
});
// Only read-only consumers may project away optional top-level fields. Keep the
// strict schema for anything that may serialize a replacement master.
export const ReadableMasterSchema = MasterSchema.strip();
export type Master = ReturnType<typeof MasterSchema.parse>;
export interface LoadedMaster {
  master: Master | null;
  hash: string | null;
}

export class MasterUnknownMetadata extends Error {
  readonly code = 'master-unknown-metadata';
  constructor() {
    super('Cannot write master with unknown metadata');
  }
}

function parseWritableMaster(value: unknown): Master {
  const strict = MasterSchema.safeParse(value);
  if (strict.success) return strict.data;
  // Recheck the readable projection: strict parsing may have skipped semantic
  // refinements when an extra key was present. Do not tag malformed known state.
  if (
    strict.error.issues.some(
      (issue) => issue.code === 'unrecognized_keys' && issue.path.length === 0,
    ) &&
    ReadableMasterSchema.safeParse(value).success
  )
    throw new MasterUnknownMetadata();
  throw strict.error;
}

/** Object keys are canonical; array order remains domain data and is never silently changed. */
function sortedJson(value: unknown, indentation: number): string {
  function ordered(v: unknown): unknown {
    if (Array.isArray(v)) return v.map(ordered);
    if (v !== null && typeof v === 'object')
      return Object.fromEntries(
        Object.entries(v)
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([k, x]) => [k, ordered(x)]),
      );
    return v;
  }
  return JSON.stringify(ordered(value), null, indentation) + '\n';
}

export function stableJson(value: unknown): string {
  return sortedJson(value, 2);
}

/** Keep master files compact without changing report, review or proof fingerprints. */
export function masterFileJson(master: Master): string {
  return sortedJson(master, 0);
}
const hash = (bytes: string) => createHash('sha256').update(bytes).digest('hex');
const missing = (e: unknown) => (e as NodeJS.ErrnoException).code === 'ENOENT';
// Reject lossy decoding; preserve a leading BOM so JSON validation also rejects it.
async function readUtf8(path: string): Promise<string> {
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await readFile(path));
}
async function bytesAt(path: string): Promise<string | null> {
  try {
    return await readUtf8(path);
  } catch (e) {
    if (missing(e)) return null;
    throw e;
  }
}
async function flushDirectory(path: string) {
  const handle = await open(path, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}
async function writeFlushed(path: string, bytes: string) {
  const handle = await open(path, 'wx', 0o600);
  try {
    await handle.writeFile(bytes, 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
}
export class StorageConflict extends Error {}
export class StorageLocked extends Error {}

/** A held lock spans read, collection and commit. All mutators must use this repository. */
export async function withMasterWriter<T>(
  path: string,
  action: (writer: MasterWriter) => Promise<T>,
): Promise<T> {
  const absolute = resolve(path);
  const directory = dirname(absolute);
  await mkdir(directory, { recursive: true });
  const lock = `${absolute}.lock`;
  try {
    await lstat(`${absolute}.lock.recovery`);
    throw new StorageLocked('Explicit lock recovery is in progress or requires manual inspection');
  } catch (e) {
    if (!missing(e)) throw e;
  }
  try {
    await mkdir(lock);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST')
      throw new StorageLocked(
        `Master lock exists: ${lock}; inspect owner.json and verify owner process/host before explicit recovery`,
      );
    throw e;
  }
  const token = randomUUID();
  const owner = stableJson({
    token,
    pid: process.pid,
    host: hostname(),
    acquiredAt: new Date().toISOString(),
  });
  let writer: LockedMasterWriter | undefined;
  try {
    await writeFlushed(`${lock}/owner.json`, owner);
    writer = new LockedMasterWriter(absolute, async () => {
      if ((await bytesAt(`${lock}/owner.json`)) !== owner)
        throw new StorageConflict('Writer no longer owns the lock');
    });
    return await action(writer);
  } finally {
    writer?.close();
    // Never remove a replacement lock, even when the action failed.
    if ((await bytesAt(`${lock}/owner.json`)) === owner) await rm(lock, { recursive: true });
  }
}

export interface MasterWriter {
  readonly path: string;
  assertOwnership(): Promise<void>;
  load(): Promise<LoadedMaster>;
  replace(loaded: LoadedMaster, proposal: unknown): Promise<LoadedMaster>;
}
class LockedMasterWriter implements MasterWriter {
  #active = true;
  #busy = false;
  constructor(
    readonly path: string,
    private readonly assertOwner: () => Promise<void>,
  ) {}
  close() {
    this.#active = false;
  }
  private async guard() {
    if (!this.#active) throw new StorageConflict('Writer session is closed');
    await this.assertOwner();
  }
  async assertOwnership(): Promise<void> {
    await this.guard();
  }
  async load(): Promise<LoadedMaster> {
    await this.guard();
    const bytes = await bytesAt(this.path);
    return bytes === null
      ? { master: null, hash: null }
      : { master: parseWritableMaster(JSON.parse(bytes)), hash: hash(bytes) };
  }
  async replace(loaded: LoadedMaster, proposal: unknown): Promise<LoadedMaster> {
    if (this.#busy) throw new StorageConflict('A commit is already in progress');
    this.#busy = true;
    const temporary = `${this.path}.${randomUUID()}.tmp`;
    let created = false;
    try {
      await this.guard();
      const candidate = MasterSchema.parse(proposal);
      if (candidate.revision !== (loaded.master?.revision ?? 0) + 1)
        throw new StorageConflict('Master revision must advance exactly once');
      const previous = await bytesAt(this.path);
      if ((previous === null ? null : hash(previous)) !== loaded.hash)
        throw new StorageConflict('Loaded master hash changed');
      // Validate again: a caller cannot replace an invalid existing master using a forged snapshot.
      if (previous !== null) {
        const existing = parseWritableMaster(JSON.parse(previous));
        if (existing.revision !== loaded.master?.revision)
          throw new StorageConflict('Loaded revision changed');
      }
      const bytes = masterFileJson(candidate);
      created = true;
      await writeFlushed(temporary, bytes);
      const staged = await readUtf8(temporary);
      MasterSchema.parse(JSON.parse(staged));
      if (staged !== bytes) throw new StorageConflict('Staged master changed');
      if (previous !== null) {
        const backup = `${this.path}.backup-${hash(previous)}.json`;
        try {
          await writeFlushed(backup, previous);
        } catch (e) {
          if (
            (e as NodeJS.ErrnoException).code !== 'EEXIST' ||
            (await readUtf8(backup)) !== previous
          )
            throw e;
          const existingBackup = await open(backup, 'r');
          try {
            await existingBackup.sync();
          } finally {
            await existingBackup.close();
          }
        }
        await flushDirectory(dirname(this.path));
      }
      await this.guard();
      if ((await bytesAt(this.path)) !== previous)
        throw new StorageConflict('Master changed before replacement');
      await rename(temporary, this.path);
      await flushDirectory(dirname(this.path));
      return { master: candidate, hash: hash(bytes) };
    } finally {
      this.#busy = false;
      if (created) await rm(temporary, { force: true });
    }
  }
}
