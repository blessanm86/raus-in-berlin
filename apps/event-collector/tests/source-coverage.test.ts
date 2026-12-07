import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import {
  SourceOccurrenceSchema,
  SourceDefinitionSchema,
  ProviderRegistrySchema,
  RunIdSchema,
  LocationIdSchema,
  type SourceOutcome,
} from '@raus-in-berlin/events';
import {
  gateProviders,
  promotableObservations,
  type ParsedPage,
  type CrawlRequest,
} from '../src/sources/coverage.js';
import { crawlLegacyCoverage as crawlSource } from '../src/sources/legacy-coverage.js';
import { SourceTransport } from '../src/sources/transport.js';
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((path) => rm(path, { force: true, recursive: true })));
});
const runId = RunIdSchema.parse('run:fixture');
const source = SourceDefinitionSchema.parse({
  schemaVersion: 1,
  id: 'source:programme',
  adapterVersion: '1',
  origin: 'venue-owned',
  venuePageUrl: 'https://example.invalid/',
  delegationUrl: null,
  allowedHosts: ['example.invalid'],
  entryUrls: ['https://example.invalid/programme?month=1'],
  servedVenueIds: ['venue:fixture'],
  servedLocationIds: ['location:hall', 'location:studio'],
  discovery: 'html',
  terminationRule: 'Visible final programme page',
  emptyResultRule: 'Explicit empty programme notice',
  maxRequests: 20,
  maxDurationMs: 1000,
});
const fixture = {
  adapterVersion: '1',
  passed: true,
  reference: 'tests/fixtures/accepted-programme',
};
const catalog = JSON.parse(
  await readFile(
    new URL('../../../packages/events/tests/fixtures/catalog.json', import.meta.url),
    'utf8',
  ),
);
const observation = (id: number, body: string) => {
  const o = structuredClone(catalog.sourceOccurrences[0]);
  o.id = `observation:record-${id}`;
  o.identity.occurrenceKey = `record-${id}`;
  o.identity.nativePerformanceId = String(id);
  o.identity.aliases = [];
  o.evidence[0].captureHash = createHash('sha256').update(body).digest('hex');
  return SourceOccurrenceSchema.parse(o);
};
const page = (extra: Partial<ParsedPage> = {}): ParsedPage => ({
  observations: [],
  links: [],
  termination: 'source-end',
  emptyEvidence: false,
  hydrationMatched: true,
  scopeProven: true,
  locationIds: [...source.servedLocationIds],
  evidenceLocator: '#programme',
  ...extra,
});
async function run(
  pages: Record<string, { body: string; parsed: ParsedPage; status?: number }>,
  overrides: Partial<CrawlRequest> = {},
  extra: { now?: () => number } = {},
) {
  const root = await mkdtemp(join(tmpdir(), 'coverage-tests-'));
  roots.push(root);
  const seen: string[] = [];
  const transport = new SourceTransport({
    runId,
    allowedHosts: source.allowedHosts,
    captureRoot: root,
    sleep: async () => {},
    ...extra,
    fetch: async (url) => {
      const key = String(url).replace('https://example.invalid', '');
      seen.push(key);
      const selected = pages[key];
      if (!selected) return new Response('missing', { status: 404 });
      return new Response(selected.body, { status: selected.status ?? 200 });
    },
  });
  const outcome = await crawlSource(
    { source, runId, scope: { kind: 'all-published' }, fixture, ...overrides },
    {
      transport,
      parse: (response) => {
        const selected = pages[response.url.replace('https://example.invalid', '')];
        if (!selected) throw new Error('missing parser fixture');
        return selected.parsed;
      },
      ...extra,
    },
  );
  return { outcome, seen };
}
const codes = (outcome: SourceOutcome) => outcome.diagnostics.map((d) => d.code);
describe('Crawlee graph and acceptance gates (offline)', () => {
  it('follows identity query/month/pagination and required details to explicit end on every fresh run', async () => {
    const pages = {
      '/programme?month=1': {
        body: 'month1',
        parsed: page({
          termination: null,
          observations: [observation(1, 'month1')],
          links: [
            { url: '?month=2', kind: 'month' },
            { url: '/event?eventdate_id=42', kind: 'detail' },
          ],
        }),
      },
      '/programme?month=2': {
        body: 'month2',
        parsed: page({ observations: [observation(2, 'month2')] }),
      },
      '/event?eventdate_id=42': {
        body: 'detail42',
        parsed: page({ observations: [observation(3, 'detail42')], termination: null }),
      },
    };
    for (let i = 0; i < 2; i++) {
      const { outcome, seen } = await run(pages);
      expect(outcome.status).toBe('success');
      expect(outcome.observations).toHaveLength(3);
      expect(seen).toHaveLength(3);
      expect(seen).toContain('/event?eventdate_id=42');
      expect(outcome.requestCount).toBe(3);
    }
  });
  it('requires affirmative empty evidence and accepted fixture validation', async () => {
    const empty = {
      '/programme?month=1': {
        body: 'empty',
        parsed: page({ termination: 'explicit-empty', emptyEvidence: true }),
      },
    };
    expect((await run(empty)).outcome.status).toBe('success');
    expect(codes((await run(empty, { fixture: { ...fixture, passed: false } })).outcome)).toContain(
      'fixture-validation-required',
    );
    const silent = await run({ '/programme?month=1': { body: 'blank', parsed: page() } });
    expect(codes(silent.outcome)).toContain('unexplained-empty');
  });
  it.each([
    ['proved-empty studio', ['location:hall'], ['location:hall'], 200, 'accepted', []],
    [
      'advertised studio lost',
      ['location:hall', 'location:studio'],
      ['location:hall'],
      200,
      'quarantined',
      ['required-room-missing'],
    ],
    ['all assignments lost', [], [], 200, 'quarantined', ['required-room-missing']],
    ['listing inaccessible', [], [], 403, 'quarantined', ['transport-http-403']],
    [
      'historical unknown after Berlin midnight',
      [],
      [],
      200,
      'accepted',
      [],
      '2026-10-25T23:30:00Z',
    ],
  ] as const)(
    'gates room evidence: %s',
    async (
      _name,
      listed,
      assigned,
      status,
      disposition,
      expected,
      at: string = '2026-10-25T09:00:00Z',
    ) => {
      const registry = ProviderRegistrySchema.parse({
        schemaVersion: 1,
        venues: catalog.venues,
        locations: catalog.locations,
        sources: [source],
        providers: [
          {
            schemaVersion: 1,
            id: 'provider:fixture',
            venueId: 'venue:fixture',
            sourceIds: [source.id],
            locationIds: ['location:hall', 'location:studio'],
            state: 'enabled',
            blockedReason: null,
            coverageContractVersion: '1',
            acceptanceUnit: 'whole-provider',
            fixturePaths: ['fixtures/programme'],
          },
        ],
      });
      const body = 'complete hall and studio programme';
      const row = observation(1, body);
      row.facts.locationIds = assigned.map((id) => LocationIdSchema.parse(id));
      const { outcome } = await run(
        {
          '/programme?month=1': {
            body,
            status,
            parsed: page({
              observations: [row],
              listedLocationIds: listed.map((id) => LocationIdSchema.parse(id)),
            }),
          },
        },
        {},
        { now: () => Date.parse(at) },
      );
      const result = gateProviders({
        registry,
        runId,
        scope: outcome.requestedScope,
        startedAt: outcome.startedAt,
        finishedAt: outcome.finishedAt,
        sources: [outcome],
      })[0]!;
      expect(result.disposition).toBe(disposition);
      if (status === 403) {
        expect(codes(outcome)).toEqual(expect.arrayContaining([...expected]));
        expect(codes(outcome)).not.toContain('required-room-missing');
      } else {
        expect(codes(outcome)).toEqual(expected);
      }
      expect(result.reasons.map((d) => d.code)).toEqual(
        disposition === 'accepted' ? [] : ['source-not-accepted'],
      );
      expect(promotableObservations(result, source.servedLocationIds)).toHaveLength(
        disposition === 'accepted' && assigned.length > 0 ? 1 : 0,
      );
      if (listed.length === 2) {
        expect(outcome.diagnostics[0]?.evidence[0]?.locator).toBe('#programme');
      }
    },
  );
  it('quarantines repeated content, loops, missing end, hydration and rooms', async () => {
    const initial = {
      body: 'same',
      parsed: page({ termination: null, links: [{ url: '?month=2', kind: 'month' }] }),
    };
    const repeated = await run({
      '/programme?month=1': initial,
      '/programme?month=2': { body: 'same', parsed: page({ emptyEvidence: true }) },
    });
    expect(codes(repeated.outcome)).toContain('repeated-page');
    const loop = await run({
      '/programme?month=1': {
        body: 'one',
        parsed: page({ links: [{ url: '?month=1', kind: 'page' }] }),
      },
    });
    expect(codes(loop.outcome)).toContain('pagination-loop');
    for (const [parsed, expected] of [
      [page({ termination: null }), 'unproven-termination'],
      [page({ hydrationMatched: false }), 'hydration-mismatch'],
      [page({ locationIds: [] }), 'required-room-missing'],
    ] as const) {
      expect(
        codes((await run({ '/programme?month=1': { body: 'one', parsed } })).outcome),
      ).toContain(expected);
    }
  });
  it('required detail failures and source wire request caps stay partial', async () => {
    const pages = {
      '/programme?month=1': {
        body: 'list',
        parsed: page({
          observations: [observation(1, 'list')],
          links: [{ url: '/missing', kind: 'detail' }],
        }),
      },
    };
    expect(codes((await run(pages)).outcome)).toContain('required-detail-failed');
    const capped = await run(pages, { source: { ...source, maxRequests: 1 } });
    expect(codes(capped.outcome)).toContain('discovery-cap');
    expect(capped.seen).toHaveLength(1);
    const retries = await run(
      { '/programme?month=1': { body: 'outage', parsed: page(), status: 503 } },
      { source: { ...source, maxRequests: 2 } },
    );
    expect(retries.seen).toHaveLength(2);
    expect(retries.outcome.requestCount).toBe(2);
    expect(retries.outcome.status).not.toBe('success');
  });
  it('links terminal HTTP diagnostics to retained evidence without raw secrets', async () => {
    const { outcome } = await run({
      '/programme?month=1': {
        body: 'blocked response with private text',
        parsed: page(),
        status: 403,
      },
    });
    const diagnostic = outcome.diagnostics.find((d) => d.code === 'transport-http-403');
    expect(diagnostic?.evidence).toHaveLength(1);
    expect(diagnostic?.evidence[0]).toMatchObject({
      sourceId: source.id,
      runId,
      url: source.entryUrls[0],
      locator: 'http-error',
      excerpt: null,
      captureHash: createHash('sha256').update('blocked response with private text').digest('hex'),
    });
    expect(JSON.stringify(outcome)).not.toContain('private text');
  });
  it('time ceilings remain partial and never infer completion', async () => {
    let time = Date.parse('2026-10-18T18:00:00Z');
    const { outcome } = await run(
      {
        '/programme?month=1': {
          body: 'one',
          parsed: page({ observations: [observation(1, 'one')] }),
        },
      },
      {},
      {
        now: () => {
          const current = time;
          time += 2000;
          return current;
        },
      },
    );
    expect(codes(outcome)).toContain('time-cap');
    expect(outcome.status).not.toBe('success');
  });
  it('consolidates identical occurrences and rejects contradictory facts', async () => {
    const same = observation(1, 'one');
    const duplicate = structuredClone(same);
    duplicate.evidence[0]!.locator = '#second';
    duplicate.ticketUrls = ['https://tickets.invalid/42'];
    duplicate.identity.aliases = ['older-key'];
    const accepted = await run({
      '/programme?month=1': { body: 'one', parsed: page({ observations: [same, duplicate] }) },
    });
    expect(accepted.outcome.observations).toHaveLength(1);
    expect(accepted.outcome.partitions[0]?.duplicateCount).toBe(1);
    expect(accepted.outcome.observations[0]?.evidence).toHaveLength(2);
    expect(accepted.outcome.observations[0]?.ticketUrls).toContain('https://tickets.invalid/42');
    expect(accepted.outcome.observations[0]?.identity.aliases).toContain('older-key');
    const changed = structuredClone(same);
    changed.facts.title = 'contradiction';
    expect(
      (
        await run({
          '/programme?month=1': { body: 'one', parsed: page({ observations: [same, changed] }) },
        })
      ).outcome.status,
    ).not.toBe('success');
  });
  it('blocks browser-only sources and detects empty required details and cross-entry cycles', async () => {
    const pages = {
      '/programme?month=1': {
        body: 'one',
        parsed: page({ links: [{ url: '/detail', kind: 'detail' }] }),
      },
      '/detail': { body: 'detail', parsed: page() },
    };
    expect(codes((await run(pages)).outcome)).toContain('required-detail-failed');
    const blocked = await run(pages, { source: { ...source, discovery: 'browser' } });
    expect(blocked.outcome.status).toBe('blocked');
    expect(blocked.seen).toEqual([]);
    const cycle = await run(
      {
        '/programme?month=1': {
          body: 'one',
          parsed: page({ links: [{ url: '?month=2', kind: 'page' }] }),
        },
        '/programme?month=2': {
          body: 'two',
          parsed: page({ links: [{ url: '?month=1', kind: 'page' }] }),
        },
      },
      {
        source: {
          ...source,
          entryUrls: [
            'https://example.invalid/programme?month=1',
            'https://example.invalid/programme?month=2',
          ],
        },
      },
    );
    expect(codes(cycle.outcome)).toContain('pagination-loop');
  });
  it('gates large count drops and warns on optional field distribution drops', async () => {
    const previous = (
      await run({
        '/programme?month=1': {
          body: 'old',
          parsed: page({
            observations: Array.from({ length: 10 }, (_, i) => {
              const o = observation(i, 'old');
              o.facts.description = 'full';
              return o;
            }),
          }),
        },
      })
    ).outcome;
    expect(previous.status).toBe('success');
    const dropped = (
      await run(
        {
          '/programme?month=1': {
            body: 'new',
            parsed: page({
              observations: Array.from({ length: 6 }, (_, i) => observation(i, 'new')),
            }),
          },
        },
        { previous },
      )
    ).outcome;
    expect(codes(dropped)).toContain('count-drop-review');
    expect(codes(dropped)).toContain('field-regression-description');
    const boundary = (
      await run(
        {
          '/programme?month=1': {
            body: 'new',
            parsed: page({
              observations: Array.from({ length: 7 }, (_, i) => observation(i, 'new')),
            }),
          },
        },
        { previous },
      )
    ).outcome;
    expect(boundary.status).toBe('success');
    expect(codes(boundary)).toContain('field-regression-description');
    expect(codes(boundary)).not.toContain('count-drop-review');
  });
  it('reviews required status/notice loss even when optional ticket URLs also disappear', async () => {
    const old = observation(1, 'old');
    old.facts.lifecycle = 'cancelled';
    old.facts.availability = 'sold_out';
    old.ticketUrls = ['https://tickets.invalid/1'];
    old.facts.notices = [
      {
        kind: 'cancellation',
        text: 'Cancelled',
        priorSchedule: null,
        priorLocationIds: [],
        replacementOccurrenceId: null,
        evidence: old.evidence,
      },
    ];
    const previous = (
      await run({ '/programme?month=1': { body: 'old', parsed: page({ observations: [old] }) } })
    ).outcome;
    const current = observation(1, 'new');
    const changed = (
      await run(
        { '/programme?month=1': { body: 'new', parsed: page({ observations: [current] }) } },
        { previous },
      )
    ).outcome;
    expect(codes(changed)).toContain('critical-field-loss-review');
    expect(changed.status).not.toBe('success');
  });
  it('accepts optional ticket-only loss with unchanged occurrence identity and required event facts', async () => {
    const old = observation(1, 'ticket-before');
    old.ticketUrls = ['https://tickets.invalid/optional'];
    const previous = (
      await run({
        '/programme?month=1': { body: 'ticket-before', parsed: page({ observations: [old] }) },
      })
    ).outcome;
    const current = observation(1, 'ticket-after');
    current.ticketUrls = [];
    const result = (
      await run(
        {
          '/programme?month=1': { body: 'ticket-after', parsed: page({ observations: [current] }) },
        },
        { previous },
      )
    ).outcome;
    expect(previous.status).toBe('success');
    expect(result.status).toBe('success');
    expect(result.scopeComplete).toBe(true);
    expect(result.observations[0]!.identity).toEqual(previous.observations[0]!.identity);
    expect(result.observations[0]!.facts).toEqual(previous.observations[0]!.facts);
    expect(result.observations[0]!.ticketUrls).toEqual([]);
  });
  it('rejects loss of a change notice but accepts optional field losses', async () => {
    const old = observation(1, 'required-before');
    old.ticketUrls = ['https://tickets.invalid/optional'];
    old.facts.lifecycle = 'cancelled';
    old.facts.availability = 'sold_out';
    old.facts.schedule.show = {
      localDate: '2026-10-25',
      localTime: '20:00',
      timezone: 'Europe/Berlin',
      resolution: 'resolved',
      instant: '2026-10-25T19:00:00.000Z',
      offset: '+01:00',
      rawText: '25.10.2026 20:00',
      interpretation: 'Controlled explicit clock for required-field loss regression',
    };
    old.facts.schedule.doors = structuredClone(old.facts.schedule.show);
    old.facts.schedule.end = structuredClone(old.facts.schedule.show);
    old.facts.notices = [
      {
        kind: 'cancellation',
        text: 'Cancelled',
        priorSchedule: null,
        priorLocationIds: [],
        replacementOccurrenceId: null,
        evidence: old.evidence,
      },
    ];
    SourceOccurrenceSchema.parse(old);
    const previous = (
      await run({
        '/programme?month=1': { body: 'required-before', parsed: page({ observations: [old] }) },
      })
    ).outcome;
    expect(previous.status).toBe('success');
    for (const field of ['lifecycle', 'availability', 'notice', 'doors', 'end', 'show-clock']) {
      const body = 'required-after-' + field,
        current = observation(1, body);
      current.facts = structuredClone(old.facts);
      current.ticketUrls = [];
      for (const notice of current.facts.notices) notice.evidence = current.evidence;
      if (field === 'lifecycle') current.facts.lifecycle = 'unknown';
      if (field === 'availability') current.facts.availability = 'unknown';
      if (field === 'notice') current.facts.notices = [];
      if (field === 'doors') current.facts.schedule.doors = null;
      if (field === 'end') current.facts.schedule.end = null;
      if (field === 'show-clock')
        current.facts.schedule.show = {
          ...current.facts.schedule.show!,
          localTime: null,
          instant: null,
          offset: null,
          resolution: 'date_only',
        };
      const result = (
        await run(
          { '/programme?month=1': { body, parsed: page({ observations: [current] }) } },
          { previous },
        )
      ).outcome;
      expect(codes(result), field).toContain(
        field === 'notice' ? 'critical-field-loss-review' : 'optional-field-loss',
      );
      expect(result.scopeComplete, field).toBe(field !== 'notice');
    }
  });
  it('retains full source evidence while routing promotable observations by provider location', async () => {
    const good = (
      await run({
        '/programme?month=1': {
          body: 'one',
          parsed: page({ observations: [observation(1, 'one')] }),
        },
      })
    ).outcome;
    const registry = ProviderRegistrySchema.parse({
      schemaVersion: 1,
      venues: catalog.venues,
      locations: catalog.locations,
      sources: [source],
      providers: [
        {
          schemaVersion: 1,
          id: 'provider:fixture',
          venueId: 'venue:fixture',
          sourceIds: [source.id],
          locationIds: ['location:hall'],
          state: 'enabled',
          blockedReason: null,
          coverageContractVersion: '1',
          acceptanceUnit: 'whole-provider',
          fixturePaths: ['fixtures/programme'],
        },
      ],
    });
    good.observations[0]!.facts.locationIds = [catalog.locations[1].id];
    const accepted = gateProviders({
      registry,
      runId,
      scope: { kind: 'all-published' },
      startedAt: good.startedAt,
      finishedAt: good.finishedAt,
      sources: [good],
    })[0]!;
    expect(accepted.disposition).toBe('accepted');
    expect(accepted.sources[0]?.observations).toHaveLength(1);
    expect(promotableObservations(accepted, ['location:hall'])).toEqual([]);
  });
  it('quarantines whole providers on shared failures while independent provider succeeds without mutating previous data', async () => {
    const good = (
      await run({
        '/programme?month=1': {
          body: 'one',
          parsed: page({ observations: [observation(1, 'one')] }),
        },
      })
    ).outcome;
    const registry = ProviderRegistrySchema.parse({
      schemaVersion: 1,
      venues: catalog.venues,
      locations: catalog.locations,
      sources: [source, { ...source, id: 'source:required' }],
      providers: [
        {
          schemaVersion: 1,
          id: 'provider:fixture',
          venueId: 'venue:fixture',
          sourceIds: [source.id, 'source:required'],
          locationIds: source.servedLocationIds,
          state: 'enabled',
          blockedReason: null,
          coverageContractVersion: '1',
          acceptanceUnit: 'whole-provider',
          fixturePaths: ['fixtures/programme'],
        },
      ],
    });
    const before = structuredClone(good.observations);
    const input = {
      registry,
      runId,
      scope: { kind: 'all-published' as const },
      startedAt: good.startedAt,
      finishedAt: good.finishedAt,
      sources: [good],
    };
    const rejected = gateProviders(input)[0]!;
    expect(rejected.disposition).toBe('quarantined');
    expect(promotableObservations(rejected, source.servedLocationIds)).toEqual([]);
    expect(good.observations).toEqual(before);
    registry.providers[0]!.sourceIds = [source.id];
    const accepted = gateProviders(input)[0]!;
    expect(accepted.disposition).toBe('accepted');
    expect(promotableObservations(accepted, source.servedLocationIds)).toHaveLength(1);
  });
});
