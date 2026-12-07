import { proposeReconciliation } from '../src/events/reconcile.js';
import { emptyIdentityState } from '../src/events/identity.js';
import { emptyLifecycleState } from '../src/events/lifecycle-state.js';
import { LOCATION as GRETCHEN, HUXLEYS } from '../src/venues/gretchen/definition.js';
import { METROPOL } from '../src/venues/columbia-theater/definition.js';
import { join } from 'node:path';
import { writeFile, mkdir, cp } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { fifteenProviderFixture } from './helpers/fifteen-provider-fixture.js';
import { collect } from '../src/collector/collect.js';
import { MasterSchema } from '../src/storage/master.js';
import { exportPublicSnapshot } from '../src/snapshot/export.js';
const semantics = (m: ReturnType<typeof MasterSchema.parse>) =>
  m.sourceOccurrences
    .map((o) => ({ id: o.id, identity: o.identity, payloadHash: o.payloadHash }))
    .sort((a, b) => a.id.localeCompare(b.id));
it('combines fifteen genuine adapters and preserves failed-provider facts independently; synthetic source envelopes are not hosted health', async () => {
  const f = await fifteenProviderFixture(),
    first = await collect({}, f.services);
  expect(
    first.summary.accepted,
    JSON.stringify(
      first.collection?.results.map((p) => [
        p.providerId,
        p.reasons,
        p.sources.map((s) => s.diagnostics),
      ]),
    ),
  ).toBe(15);
  expect(first.committed).toBe(true);
  expect(first.summary.rejected).toBe(0);
  expect(first.summary.identityReviews).toBe(1);
  expect(first.summary.classificationPending).toBeGreaterThan(0);
  expect(first.exitCode).toBe(2);
  MasterSchema.parse(first.master);
  expect(
    first.collection!.results.filter((p) => p.disposition === 'accepted').map((p) => p.providerId),
  ).toEqual([
    'provider:heimathafen-neukoelln',
    'provider:schokoladen',
    'provider:cassiopeia',
    'provider:pfefferberg-theater',
    'provider:kesselhaus',
    'provider:badehaus',
    'provider:astra-kulturhaus',
    'provider:tempodrom',
    'provider:columbiahalle',
    'provider:comedy-cafe-berlin',
    'provider:lido',
    'provider:privatclub',
    'provider:columbia-theater',
    'provider:bi-nuu',
    'provider:gretchen',
  ]);
  expect(
    Object.fromEntries(
      first.collection!.results.map((p) => [
        p.providerId,
        p.sources.reduce((n, s) => n + s.observations.length, 0),
      ]),
    ),
  ).toEqual({
    'provider:heimathafen-neukoelln': 27,
    'provider:schokoladen': 4,
    'provider:cassiopeia': 4,
    'provider:pfefferberg-theater': 7,
    'provider:kesselhaus': 0,
    'provider:badehaus': 11,
    'provider:astra-kulturhaus': 1,
    'provider:tempodrom': 1,
    'provider:columbiahalle': 11,
    'provider:comedy-cafe-berlin': 8,
    'provider:lido': 14,
    'provider:privatclub': 1,
    'provider:columbia-theater': 13,
    'provider:bi-nuu': 5,
    'provider:gretchen': 17,
  });
  const senta = first.master!.sourceOccurrences.filter(
    (o) => o.facts.title.toLowerCase() === 'senta',
  );
  expect(senta.map((o) => [o.identity.sourceId, o.facts.schedule.show?.localDate])).toEqual([
    ['source:lido-programme', '2026-12-06'],
    ['source:columbia-theater-programme', '2027-12-12'],
  ]);
  expect(
    first.master!.occurrences.filter((o) =>
      o.sourceOccurrenceIds.some((id) => senta.some((s) => s.id === id)),
    ),
  ).toHaveLength(2);
  const proposal = proposeReconciliation({
    master: MasterSchema.parse({
      ...first.master,
      revision: 1,
      sourceOccurrences: [],
      occurrences: [],
      runs: [],
      revisions: [],
      identity: emptyIdentityState(),
      lifecycle: emptyLifecycleState(),
    }),
    report: first.collection!,
  });
  expect(proposal.identity.quarantined).toEqual([]);
  expect(
    proposal.identity.reviews.map((r) => ({
      reason: r.reason,
      rows: r.observationIds.map((id) => {
        const o = first.master!.sourceOccurrences.find((o) => o.id === id)!;
        return [o.identity.sourceId, o.identity.occurrenceKey, o.facts.schedule.show?.localDate];
      }),
    })),
  ).toEqual([
    {
      reason: 'similar-cross-source',
      rows: [
        [
          'source:lido-programme',
          'https://www.lido-berlin.de/events/2026-12-06-senta',
          '2026-12-06',
        ],
        ['source:columbia-theater-programme', 'columbia-theater:28356', '2027-12-12'],
      ],
    },
  ]);
  const second = await collect({}, f.services);
  expect(second.summary.accepted).toBe(15);
  expect(semantics(second.master!)).toEqual(semantics(first.master!));
  expect(
    second
      .master!.sourceOccurrences.filter((o) => o.identity.sourceId === 'source:lido-programme')
      .map((o) => new URL(o.identity.occurrenceKey).pathname.split('/').at(-1))
      .sort(),
  ).toEqual([
    '0024-11-26-glaive',
    '2025-11-28-johnny-mahoro',
    '2026-06-30-demented-are-go-',
    '2026-11-18-kasimir1441',
    '2026-11-20-cassia',
    '2026-11-21-headless-party---the-home-of-core---alternative-rock-',
    '2026-12-06-senta',
    '2026-12-09-georgia-cavallo',
    '2026-12-09-oathbreaker',
    '2027-02-14-alex-sampson',
    '2027-03-05-south-arcade',
    '2027-03-15-dea-matrona',
    '2027-04-30-nichtseattle',
    '2027-11-13-laura-cox',
  ]);
  const ids = (source: string) =>
    second
      .master!.sourceOccurrences.filter((o) => o.identity.sourceId === source)
      .map((o) => o.identity.nativePerformanceId)
      .sort();
  expect(ids('source:privatclub-programme')).toEqual(['21518']);
  expect(ids('source:bi-nuu-programme')).toEqual([
    '4o5wvdeqvojixn4',
    'h121snolgv684ji',
    'p858vjvye79vewl',
    'qreb5goudypnj4p',
    'ylby4nhhd4ugknn',
  ]);
  expect(ids('source:columbia-theater-programme')).toEqual([
    '27515',
    '27576',
    '27721',
    '27814',
    '27826',
    '27927',
    '28040',
    '28044',
    '28126',
    '28148',
    '28175',
    '28176',
    '28356',
  ]);
  expect(ids('source:gretchen-programme')).toEqual([
    '3494',
    '3503',
    '3516',
    '3524',
    '3546',
    '3547',
    '3573',
    '3599',
    '3614',
    '3620',
    '3622',
    '3623',
    '3627',
    '3630',
    '3635',
    '3643',
    '3651',
  ]);
  const snapshot = exportPublicSnapshot(second.master!, { now: f.services.clock() });
  expect(snapshot.coverage.filter((p) => p.selected)).toHaveLength(15);
  expect(snapshot.events.some((e) => e.locationIds.includes(GRETCHEN))).toBe(true);
  expect(snapshot.events.some((e) => e.locationIds.includes(HUXLEYS))).toBe(false);
  expect(snapshot.events.some((e) => e.locationIds.includes(METROPOL))).toBe(false);
  const canonicalFacts = (m: ReturnType<typeof MasterSchema.parse>) =>
    m.occurrences
      .map((o) => ({
        id: o.id,
        aliases: o.aliases,
        sourceOccurrenceIds: o.sourceOccurrenceIds,
        facts: { ...o.facts, notices: o.facts.notices.map(({ evidence, ...n }) => n) },
      }))
      .sort((a, b) => a.id.localeCompare(b.id));
  const publicFields = (m: ReturnType<typeof MasterSchema.parse>) =>
    exportPublicSnapshot(m, { now: f.services.clock() })
      .events.map((e) => ({
        id: e.id,
        sourceLinks: e.sourceLinks,
        ticketUrls: e.ticketUrls,
        provenance: e.provenance,
      }))
      .sort((a, b) => a.id.localeCompare(b.id));
  const prior = second.master!.sourceOccurrences.filter(
    (o) => o.identity.sourceId === 'source:bi-nuu-programme',
  );
  f.fail('https://binuu.de/en/events/qreb5goudypnj4p');
  const failed = await collect({}, f.services);
  expect(failed.summary.accepted).toBe(14);
  expect(failed.summary.rejected).toBe(1);
  expect(failed.summary.missing).toBe(0);
  expect(
    failed.master!.sourceOccurrences.filter(
      (o) => o.identity.sourceId === 'source:bi-nuu-programme',
    ),
  ).toEqual(prior);
  expect(semantics(failed.master!)).toEqual(semantics(second.master!));
  expect(canonicalFacts(failed.master!)).toEqual(canonicalFacts(second.master!));
  expect(publicFields(failed.master!)).toEqual(publicFields(second.master!));
  expect(
    failed
      .master!.occurrences.filter((o) =>
        o.sourceOccurrenceIds.some((id) => prior.some((s) => s.id === id)),
      )
      .every((o) => o.freshness.state === 'stale'),
  ).toBe(true);
  expect(
    failed.collection!.results.filter((p) => p.disposition === 'accepted').map((p) => p.providerId),
  ).toContain('provider:gretchen');
  f.fail('');
  f.failOld();
  const oldFailed = await collect({}, f.services);
  expect(oldFailed.summary.accepted).toBe(14);
  expect(oldFailed.summary.rejected).toBe(1);
  expect(oldFailed.summary.missing).toBe(0);
  expect(
    oldFailed
      .collection!.results.filter((p) => p.disposition === 'accepted')
      .map((p) => p.providerId),
  ).toEqual([
    'provider:heimathafen-neukoelln',
    'provider:schokoladen',
    'provider:cassiopeia',
    'provider:kesselhaus',
    'provider:badehaus',
    'provider:astra-kulturhaus',
    'provider:tempodrom',
    'provider:columbiahalle',
    'provider:comedy-cafe-berlin',
    'provider:lido',
    'provider:privatclub',
    'provider:columbia-theater',
    'provider:bi-nuu',
    'provider:gretchen',
  ]);
  expect(publicFields(oldFailed.master!)).toEqual(publicFields(second.master!));
  expect(canonicalFacts(oldFailed.master!)).toEqual(canonicalFacts(second.master!));
  expect(f.model).not.toHaveBeenCalled();
  const event = second.master!.sourceOccurrences.find(
      (o) => o.identity.sourceId === 'source:privatclub-programme',
    )!,
    canonical = second.master!.occurrences.find((o) => o.sourceOccurrenceIds.includes(event.id))!,
    publicEvent = snapshot.events.find((e) => e.id === canonical.id)!;
  expect(publicEvent.locationIds).toEqual(['location:privatclub']);
  expect(
    publicEvent.sourceLinks.some((l) => l.url.startsWith('https://privatclub-berlin.de/')),
  ).toBe(true);
  expect(canonical.classification!.ruleTags.eventTypes.map((t) => t.id)).toEqual(['club_night']);
  expect(canonical.classification!.validationState).toBe('pending');
  if (process.env.BLE248_EVIDENCE_ROOT) {
    const out = join(process.env.BLE248_EVIDENCE_ROOT, 'synthetic-integration');
    await mkdir(out, { recursive: false });
    await cp(f.directory, join(out, 'state'), { recursive: true });
    await writeFile(
      join(out, 'summary.json'),
      JSON.stringify(
        {
          kind: 'explicitly-synthetic-fifteen-real-adapter-integration',
          referenceTime: f.services.clock(),
          accepted: 15,
          sourceCounts: Object.fromEntries(
            first.collection!.results.map((p) => [
              p.providerId,
              p.sources.reduce((n, s) => n + s.observations.length, 0),
            ]),
          ),
          canonicalOccurrences: second.master!.occurrences.length,
          publicEvents: snapshot.events.length,
          classificationPending: second.summary.classificationPending,
          initialIdentityReviews: 1,
          repeatIdentityReviews: second.summary.identityReviews,
          newFailureAccepted: 14,
          oldFailureAccepted: 14,
          missing: 0,
          sourceCanonicalPublicPreserved: true,
          modelCalls: 0,
          networkCalls: 0,
          productionWrites: 0,
          limits:
            'Synthetic complete envelopes only; no native health/full-discovery/paid-quality claim',
        },
        null,
        2,
      ) + '\n',
    );
  }
}, 90000);
