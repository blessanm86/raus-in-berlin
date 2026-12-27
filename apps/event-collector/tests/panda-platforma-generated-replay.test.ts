import { existsSync, readFileSync } from 'node:fs';
import { RunIdSchema } from '@raus-in-berlin/events';
import { expect, it } from 'vitest';
import { replayCases } from '../acceptance/venue-acceptance.js';
import { generatedProviders } from '../src/generated-venues/index.js';
import { digest } from '../src/maintenance/venue-data.js';
import quoteFixture from './fixtures/panda-platforma/title-quotes.json' with { type: 'json' };

it.skipIf(!process.env.GITHUB_ACTIONS && !existsSync('/var/run/docker.sock'))(
  'replays the installed panda-platforma programme',
  async () => {
    const entry = generatedProviders.find((row) => row.slug === 'panda-platforma' && row.active);
    expect(entry, 'active generated installation').toBeDefined();
    const cases: unknown = JSON.parse(
      readFileSync(
        new URL('./fixtures/panda-platforma/programme-v1-replay.json', import.meta.url),
        'utf8',
      ),
    );
    await replayCases(await entry!.load(), cases);
  },
  180_000,
);

it.skipIf(!process.env.GITHUB_ACTIONS && !existsSync('/var/run/docker.sock')).each([
  { name: 'double-quote typography only', before: '', after: '', accepted: true },
  { name: 'different billing', before: 'Night Train', after: 'Night Tram', accepted: false },
  { name: 'different start', before: '12/01/27', after: '14/01/27', accepted: false },
  {
    name: 'contradictory range',
    before: '12/01/27',
    after: '12/01/27 – 14/01/27',
    accepted: false,
  },
])(
  'replays the PANDA gallery and programme with $name',
  async ({ before, after, accepted }) => {
    const entry = generatedProviders.find((row) => row.slug === 'panda-platforma' && row.active);
    const { adapter, registry } = await entry!.load();
    const [gallery, programme] = registry.sources[0]!.entryUrls;
    const bodies = new Map([
      [gallery, quoteFixture.gallery],
      [programme, quoteFixture.programme.replace(before, after)],
    ]);
    const requested: string[] = [];
    const result = await adapter.collect(
      {
        runId: RunIdSchema.parse('run:panda-title-quotes'),
        scope: { kind: 'date-bounded', from: '2027-01-12', to: null },
      },
      {
        clock: () => '2027-01-11T23:00:00.000Z',
        transport: {
          async get(url, _signal, _budget, representation) {
            requested.push(url);
            const body = Buffer.from(bodies.get(url)!);
            expect(representation).toBe('html');
            return {
              url,
              body,
              status: 200,
              contentType: 'text/html',
              attempts: 1,
              capture: { sha256: digest(body), bodyPath: 'offline', provenancePath: 'offline' },
            };
          },
        },
      },
    );
    expect(requested).toEqual([gallery, programme]);
    const [source] = result.sources;
    if (!accepted) {
      expect(result.disposition).toBe('quarantined');
      expect(source!.partitions[0]!.complete).toBe(false);
      expect(source!.diagnostics.map(({ code }) => code)).toContain('conflicting-occurrence');
      return;
    }
    expect(result.disposition).toBe('accepted');
    expect(source!.partitions[0]).toMatchObject({ complete: true, duplicateCount: 1 });
    expect(
      source!.observations.map(({ identity, facts, evidence }) => ({
        post: new URL(identity.occurrenceKey).pathname,
        title: facts.title,
        date: facts.schedule.show?.localDate,
        evidence: evidence.map(({ url, captureHash }) => [url, captureHash]),
      })),
    ).toEqual([
      {
        post: '/events/film-club/',
        title: 'Film club: “Night Train”',
        date: '2027-01-12',
        evidence: [
          [gallery, digest(quoteFixture.gallery)],
          [programme, digest(quoteFixture.programme)],
        ],
      },
      {
        post: '/events/second-screening/',
        title: 'Film club: "Night Train"',
        date: '2027-01-13',
        evidence: [[programme, digest(quoteFixture.programme)]],
      },
    ]);
  },
  60_000,
);
