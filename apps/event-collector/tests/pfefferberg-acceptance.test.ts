// Historical fixture contract: explicitly replay the full saved programme.
import { readFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { collect } from '../src/collector/collect.js';
import { productionRegistry } from '../src/venues/registry.js';
import { exportPublicSnapshot } from '../src/snapshot/export.js';
import { fixture, semantic, heldout } from './helpers/five-provider-fixture.js';
it('accepts exact held-out source rows through collect/master/rules/snapshot and genuine in-memory telemetry, with stable repeated identities', async () => {
  expect(productionRegistry.providers.map((p) => p.id)).toEqual(
    expect.arrayContaining([
      'provider:heimathafen-neukoelln',
      'provider:schokoladen',
      'provider:cassiopeia',
      'provider:pfefferberg-theater',
      'provider:kesselhaus',
      'provider:badehaus',
    ]),
  );
  const f = await fixture();
  const result = await collect(
    { allPublished: true, venueIds: ['venue:pfefferberg-theater'] },
    f.services,
  );
  expect(result.summary.accepted, JSON.stringify(result.collection)).toBe(1);
  expect(result.committed).toBe(true);
  expect(result.exitCode).toBe(2);
  expect(result.master!.sourceOccurrences).toHaveLength(14);
  expect(result.summary.identityReviews).toBe(0);
  for (const c of heldout.cases) {
    const row = result.master!.sourceOccurrences.find((r) => r.detailUrl === c.sourceURL)!;
    expect(row.identity.nativePerformanceId).toBe(`eventdate:${c.card.occurrenceId}`);
    expect(row.facts.schedule.show).toMatchObject({
      localDate: c.card.localDate,
      localTime: c.card.localTime,
    });
    expect(row.facts.schedule.doors).toBeNull();
    expect(row.facts.sourceLabels.map((l) => l.value)).toEqual(
      c.card.literalClassLabels.map((l) => l.display),
    );
  }
  expect(result.summary.classificationPending).toBeGreaterThan(0);
  expect(f.model).not.toHaveBeenCalled();
  expect(
    exportPublicSnapshot(result.master!, { now: f.services.clock() }).events.length,
  ).toBeGreaterThan(0);
  expect(await readdir(f.directory)).not.toContain('ledgers');
  const repeat = await collect(
    { allPublished: true, venueIds: ['venue:pfefferberg-theater'] },
    f.services,
  );
  expect(semantic(repeat.master!.sourceOccurrences)).toEqual(
    semantic(result.master!.sourceOccurrences),
  );
  expect(repeat.summary.identityReviews).toBe(0);
  await f.telemetry.flush();
  for (const stage of [
    'run',
    'provider',
    'fetch',
    'discovery',
    'extraction',
    'validation',
    'reconciliation',
    'classification',
    'master',
    'report',
  ])
    expect(f.spans.getFinishedSpans().some((s) => s.name === `collector.${stage}`)).toBe(true);
});
it('preserves prior provider rows on a late required-calendar failure while unrelated Heimathafen succeeds', async () => {
  const f = await fixture();
  const request = { venueIds: ['venue:pfefferberg-theater', 'venue:heimathafen-neukoelln'] };
  const first = await collect(request, f.services);
  expect(first.summary.accepted).toBe(2);
  const before = first.master!.sourceOccurrences.filter((o) =>
    o.identity.sourceId.startsWith('source:pfefferberg'),
  );
  f.fail();
  const next = await collect(request, f.services);
  expect(next.summary.accepted).toBe(1);
  expect(next.summary.rejected).toBe(1);
  expect(next.exitCode).toBe(2);
  expect(
    next.master!.sourceOccurrences.filter((o) =>
      o.identity.sourceId.startsWith('source:pfefferberg'),
    ),
  ).toEqual(before);
  const report = JSON.parse(await readFile(next.reportPath!, 'utf8'));
  expect(
    report.collection.results
      .find((p: { providerId: string }) => p.providerId === 'provider:pfefferberg-theater')
      .sources.reduce((n: number, s: { observations: unknown[] }) => n + s.observations.length, 0),
  ).toBeGreaterThan(0);
  await f.telemetry.flush();
  expect(JSON.stringify(f.spans.getFinishedSpans().map((s) => s.attributes))).not.toContain(
    'sensitive source failure',
  );
});
it('binds held-out original detail/card fragments to SHA256 and UTF16 lengths', () => {
  expect(heldout.cases.filter((c) => c.heldOutFromBLE65)).toHaveLength(2);
  for (const c of heldout.cases)
    for (const f of c.fragments) {
      expect(createHash('sha256').update(f.html).digest('hex')).toBe(f.sha256);
      expect(f.html.length).toBe(f.endUTF16 - f.startUTF16);
    }
});
