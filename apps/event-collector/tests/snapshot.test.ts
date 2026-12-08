import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, writeFile, readdir, rm, symlink, link } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { PublicSnapshotSchema, PublicUrlSchema } from '@raus-in-berlin/events';
import { MasterSchema, stableJson, summarizeRun } from '../src/storage/master.js';
import { emptyIdentityState } from '../src/events/identity.js';
import { emptyLifecycleState } from '../src/events/lifecycle-state.js';
import { exportPublicSnapshot, berlinDate } from '../src/snapshot/export.js';
import { writePublicSnapshot } from '../src/snapshot/write.js';
import { snapshotMain } from '../src/snapshot/cli.js';
import { domain, report } from './fixtures/storage-domain.js';
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((p) => rm(p, { recursive: true, force: true })));
});
const master = () =>
  MasterSchema.parse({
    ...structuredClone(domain),
    identity: emptyIdentityState(),
    lifecycle: emptyLifecycleState(),
    revision: 1,
    registry: report.registry,
    runs: [summarizeRun(report)],
  });
const snapshot = (input = master(), now = '2026-10-25T12:00:00Z') =>
  exportPublicSnapshot(input, { now });
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'snapshot-tests-'));
  roots.push(root);
  return { root, input: join(root, 'master.json'), output: join(root, 'public.json') };
}
describe('public snapshot boundary', () => {
  it('validates strict public output and exports useful source/status/quality/freshness/coverage fields', () => {
    const input = master();
    input.occurrences[0]!.facts.lifecycle = 'cancelled';
    input.occurrences[0]!.provenance.push({
      field: 'lifecycle',
      evidence: input.sourceOccurrences[0]!.evidence,
    });
    const exported = snapshot(input);
    expect(PublicSnapshotSchema.parse(exported)).toEqual(exported);
    expect(exported.events).toHaveLength(1);
    expect(exported.events[0]?.sourceLinks[0]?.url).toContain('eventdate_id=42');
    expect(exported.events[0]?.lifecycle).toBe('cancelled');
    expect(exported.events[0]?.classification.state).toBe('pending');
    expect(exported.events[0]?.freshness.warnings).toContain('classification-pending');
    expect(exported.coverage[0]).toMatchObject({
      health: 'healthy',
      lastAttemptAt: '2026-10-18T18:00:00Z',
      lastAcceptedAt: '2026-10-18T18:00:00Z',
    });
    expect(exported.generatedAt).not.toBe(exported.events[0]?.freshness.lastConfirmedAt);
  });
  it.each([
    ['Tir Nan Og – Born to Folk (ABGESAGT)', 'Tir Nan Og – Born to Folk', 'cancelled', 'available'],
    ['Christian Schottstädt -ausverkauft-', 'Christian Schottstädt', 'scheduled', 'sold_out'],
    [
      'SingAlong – Mitsing-Konzert-ausverkauft-',
      'SingAlong – Mitsing-Konzert',
      'scheduled',
      'sold_out',
    ],
    ['Sophia Stel – ausverkauft', 'Sophia Stel', 'scheduled', 'sold_out'],
    [
      'Sophia Stel – Zusatzshow I – ausverkauft',
      'Sophia Stel – Zusatzshow I',
      'scheduled',
      'sold_out',
    ],
    ['AUSVERKAUFT-SOLD OUT A-TRANE', 'A-TRANE', 'scheduled', 'sold_out'],
    ['[sold out] duesenjaeger + Tremors', 'duesenjaeger + Tremors', 'scheduled', 'sold_out'],
    ['Canceld!!! New Schlippenbach Trio', 'New Schlippenbach Trio', 'cancelled', 'available'],
    ['Fällt aus: Jazz Night', 'Jazz Night', 'cancelled', 'available'],
    ['Jazz Night (verlegt)', 'Jazz Night', 'postponed', 'available'],
    ['Postponed - Jazz Night (cancelled)', 'Jazz Night', 'cancelled', 'available'],
    ['Jazz Night – Sold Out – Live Edition', 'Jazz Night – Live Edition', 'scheduled', 'sold_out'],
    ['Never Cancelled', 'Never Cancelled', 'scheduled', 'available'],
    [
      'Cancelled Culture (sold out stories)',
      'Cancelled Culture (sold out stories)',
      'scheduled',
      'available',
    ],
    [
      'Sold-out-of-ideas – die Show fällt aus dem Rahmen',
      'Sold-out-of-ideas – die Show fällt aus dem Rahmen',
      'scheduled',
      'available',
    ],
  ])(
    'projects %s without altering stored title or status',
    (title, clean, lifecycle, availability) => {
      const input = master();
      const event = input.occurrences[0]!;
      Object.assign(event.facts, { title, lifecycle: 'scheduled', availability: 'available' });
      event.provenance.push(
        { field: 'lifecycle', evidence: input.sourceOccurrences[0]!.evidence },
        { field: 'availability', evidence: input.sourceOccurrences[0]!.evidence },
      );
      event.freshness.state = 'stale';
      const output = snapshot(input).events[0]!;
      expect(output).toMatchObject({ title: clean, lifecycle, availability });
      expect(event.facts).toMatchObject({
        title,
        lifecycle: 'scheduled',
        availability: 'available',
      });
    },
  );
  it('uses Berlin local days for date-only and unresolved times at UTC/year/DST boundaries', () => {
    expect(berlinDate('2026-12-31T23:30:00Z')).toBe('2027-01-01');
    expect(berlinDate('2026-10-24T22:30:00Z')).toBe('2026-10-25');
    expect(snapshot(master(), '2026-10-24T22:30:00Z').events).toHaveLength(1);
    expect(snapshot(master(), '2026-10-25T22:30:00Z').events).toHaveLength(1);
    expect(snapshot(master(), '2026-10-25T23:30:00Z').events).toHaveLength(0);
    const unresolved = master();
    Object.assign(unresolved.occurrences[0]!.facts.schedule.show!, {
      localTime: '02:30',
      resolution: 'ambiguous',
    });
    expect(snapshot(unresolved, '2026-10-25T21:00:00Z').events).toHaveLength(1);
    expect(snapshot().events[0]?.schedule.show?.instant).toBeNull();
  });
  it('keeps ongoing overnight events by explicit end and removes ended timed events', () => {
    const input = master();
    const show = input.occurrences[0]!.facts.schedule.show!;
    Object.assign(show, {
      localDate: '2026-10-24',
      localTime: '23:00',
      resolution: 'resolved',
      instant: '2026-10-24T21:00:00Z',
      offset: '+02:00',
    });
    input.occurrences[0]!.facts.schedule.end = {
      ...show,
      localDate: '2026-10-25',
      localTime: '03:00',
      instant: '2026-10-25T02:00:00Z',
      offset: '+01:00',
    };
    expect(snapshot(input, '2026-10-25T01:00:00Z').events).toHaveLength(1);
    expect(snapshot(input, '2026-10-25T03:00:00Z').events).toHaveLength(0);
  });
  it('retains upcoming missing/stale/cancelled state and typed source check dates', () => {
    for (const state of ['missing', 'stale'] as const) {
      const input = master();
      const observation = input.sourceOccurrences[0]!;
      input.occurrences[0]!.freshness.state = state;
      input.occurrences[0]!.facts.lifecycle = 'cancelled';
      input.occurrences[0]!.provenance.push({ field: 'lifecycle', evidence: observation.evidence });
      input.lifecycle.observations = [
        {
          observationId: observation.id,
          health: state,
          missingSince: '2026-10-19T18:00:00Z',
          lastCheckedAt: '2026-10-19T18:00:00Z',
          lastAttemptAt: '2026-10-20T18:00:00Z',
        },
      ];
      const record = snapshot(input).events[0]!;
      expect(record.lifecycle).toBe('cancelled');
      expect(record.freshness.state).toBe(state);
      expect(record.freshness.missingSince).toBe('2026-10-19T18:00:00Z');
    }
  });
  it('separates undated notices, retains public prior values and resolves replacement aliases without exposing review data', () => {
    const input = master();
    const event = input.occurrences[0]!;
    event.aliases = ['event:retired'] as never;
    event.facts.kind = 'notice';
    event.facts.schedule.show = null;
    const notice = {
      kind: 'reschedule' as const,
      text: 'Date to be announced',
      priorSchedule: input.sourceOccurrences[0]!.facts.schedule,
      priorLocationIds: input.sourceOccurrences[0]!.facts.locationIds,
      replacementOccurrenceId: 'event:retired' as never,
      evidence: input.sourceOccurrences[0]!.evidence,
    };
    event.facts.notices = [notice];
    event.provenance.push({ field: 'notices', evidence: notice.evidence });
    const exported = snapshot(input);
    expect(exported.events).toEqual([]);
    expect(exported.notices).toHaveLength(1);
    expect(exported.notices[0]?.notices[0]?.replacementOccurrenceId).toBe('event:retired');
    expect(exported.notices[0]?.aliases).toContain('event:retired');
    expect(exported.notices[0]?.notices[0]?.priorSchedule?.show?.localDate).toBe('2026-10-25');
  });
  it('filters offsite/unknown locations, defaults to enabled providers and validates explicit scope', () => {
    const input = master();
    input.occurrences[0]!.facts.locationIds = ['location:studio'] as never;
    expect(
      exportPublicSnapshot(input, { now: '2026-10-25T12:00:00Z', locationIds: ['location:hall'] })
        .events,
    ).toEqual([]);
    expect(() =>
      exportPublicSnapshot(input, {
        now: '2026-10-25T12:00:00Z',
        locationIds: ['location:missing'],
      }),
    ).toThrow('Unknown snapshot location');
    input.registry.providers[0]!.state = 'disabled';
    expect(snapshot(input).events).toEqual([]);
    expect(snapshot(input).coverage[0]?.health).toBe('blocked');
  });
  it('drops credential URLs while preserving identity queries and excludes internal fields by construction', () => {
    const input = master();
    input.sourceOccurrences[0]!.ticketUrls = [
      'https://tickets.invalid/?eventdate_id=42',
      'https://tickets.invalid/?accessToken=secret',
      'https://tickets.invalid/?X-Amz-Signature=secret',
    ];
    input.occurrences[0]!.freshness.warnings = ['stack trace /private/captures/token'];
    input.occurrences[0]!.facts.schedule.show!.interpretation =
      'internal parser instruction and secret';
    const exported = snapshot(input);
    const bytes = JSON.stringify(exported);
    expect(exported.events[0]?.ticketUrls).toEqual(['https://tickets.invalid/?eventdate_id=42']);
    for (const key of [
      'captureHash',
      'locator',
      'interpretation',
      'promptVersion',
      'modelId',
      'inputHash',
      'rulesVersion',
      'revision',
      'overrides',
      'stack trace',
      '/private/captures',
    ])
      expect(bytes).not.toContain(key);
    expect(() => PublicSnapshotSchema.parse({ ...exported, costs: 4 })).toThrow();
    expect(PublicUrlSchema.safeParse('https://user:secret@example.invalid/').success).toBe(false);
  });
  it('does not publish pending/invalid model tags and surfaces validated abstention as unresolved', () => {
    const input = master();
    const classification = input.occurrences[0]!.classification!;
    classification.model = {
      tags: { eventTypes: [{ id: 'concert', evidence: ['source text'] }], musicGenres: [] },
      abstainedHeads: [],
      promptVersion: 'private',
      modelId: 'private',
      provider: 'private',
      classifiedAt: '2026-10-18T18:00:00Z',
    };
    expect(snapshot(input).events[0]?.classification.eventTypes).toEqual([]);
    classification.validationState = 'validated';
    classification.validatedAt = '2026-10-18T18:00:00Z';
    expect(snapshot(input).events[0]?.classification.eventTypes).toEqual(['concert']);
    expect(snapshot(input).events[0]?.freshness.warnings).toContain('classification-pending');
    classification.validationState = 'invalid';
    classification.validatedAt = null;
    expect(snapshot(input).events[0]?.classification.eventTypes).toEqual([]);
  });
  it('uses the venue category only when the event has no category of its own', () => {
    const unassigned = master();
    expect(snapshot(unassigned).events[0]?.classification.eventTypes).toEqual([]);

    // Rename the fixture venue consistently across the master and its registry.
    const comedyClub = MasterSchema.parse(
      JSON.parse(JSON.stringify(unassigned).replaceAll('venue:fixture', 'venue:cosmic-comedy')),
    );
    expect(snapshot(comedyClub).events[0]?.classification.eventTypes).toEqual(['comedy']);

    const classification = comedyClub.occurrences[0]!.classification!;
    classification.ruleTags.eventTypes = [{ id: 'talk_reading', evidence: ['Lesung'] }];
    expect(snapshot(comedyClub).events[0]?.classification.eventTypes).toEqual(['talk_reading']);
  });
  it('is deterministic for frozen clock/master and rejects invalid master/clock/output references', () => {
    expect(stableJson(snapshot())).toBe(stableJson(snapshot()));
    expect(() =>
      exportPublicSnapshot({ ...master(), schemaVersion: 99 } as never, {
        now: '2026-10-25T12:00:00Z',
      }),
    ).toThrow();
    expect(() => exportPublicSnapshot(master(), { now: 'not a clock' })).toThrow();
    const dangling = snapshot();
    dangling.events[0]!.notices = [
      {
        kind: 'other',
        text: 'note',
        priorSchedule: null,
        priorLocationIds: ['location:unknown'] as never,
        replacementOccurrenceId: null,
        sources: [],
      },
    ];
    expect(PublicSnapshotSchema.safeParse(dangling).success).toBe(false);
  });
  it('writes only a separate atomic public snapshot and rejects source/hardlink/symlink overwrite', async () => {
    const { input, output, root } = await fixture();
    const original = stableJson(master());
    await writeFile(input, original);
    await writePublicSnapshot({
      masterPath: input,
      outputPath: output,
      now: '2026-10-25T12:00:00Z',
    });
    expect(
      PublicSnapshotSchema.parse(JSON.parse(await readFile(output, 'utf8'))).events,
    ).toHaveLength(1);
    expect(await readFile(input, 'utf8')).toBe(original);
    expect((await readdir(root)).sort()).toEqual(['master.json', 'public.json']);
    const beforeLive = Date.now();
    await writePublicSnapshot({ masterPath: input, outputPath: output });
    const live = PublicSnapshotSchema.parse(JSON.parse(await readFile(output, 'utf8')));
    expect(Date.parse(live.generatedAt)).toBeGreaterThanOrEqual(beforeLive);
    expect(Date.parse(live.generatedAt)).toBeLessThanOrEqual(Date.now());
    const goodOutput = await readFile(output, 'utf8');
    await writeFile(input, '{invalid master');
    await expect(writePublicSnapshot({ masterPath: input, outputPath: output })).rejects.toThrow();
    expect(await readFile(output, 'utf8')).toBe(goodOutput);
    await writeFile(input, original);
    await expect(writePublicSnapshot({ masterPath: input, outputPath: input })).rejects.toThrow(
      /differ|aliases/,
    );
    const symlinkPath = join(root, 'linked.json');
    await symlink(input, symlinkPath);
    await expect(
      writePublicSnapshot({ masterPath: input, outputPath: symlinkPath }),
    ).rejects.toThrow('symlink');
    const hardlinkPath = join(root, 'hard.json');
    await link(input, hardlinkPath);
    await expect(
      writePublicSnapshot({ masterPath: input, outputPath: hardlinkPath }),
    ).rejects.toThrow('aliases');
  });
  it('CLI uses explicit paths/clock, sanitized failure output and exits with input errors', async () => {
    const { input, output } = await fixture();
    await writeFile(input, stableJson(master()));
    const processResult = spawnSync(
      process.execPath,
      [
        fileURLToPath(new URL('../dist/snapshot/cli.js', import.meta.url)),
        '--master',
        input,
        '--output',
        output,
        '--now',
        '2026-10-25T12:00:00Z',
      ],
      { encoding: 'utf8' },
    );
    expect(processResult.status, processResult.stderr).toBe(0);
    expect(PublicSnapshotSchema.parse(JSON.parse(await readFile(output, 'utf8'))).generatedAt).toBe(
      '2026-10-25T12:00:00.000Z',
    );
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    expect(
      await snapshotMain(['--master', input, '--output', output, '--now', 'secret bad clock']),
    ).toBe(1);
    expect(stderr.mock.calls.flat().join('')).not.toContain('secret');
    stderr.mockRestore();
  });
});
