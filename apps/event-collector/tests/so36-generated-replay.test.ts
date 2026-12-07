import { existsSync, readFileSync } from 'node:fs';
import { RunIdSchema } from '@raus-in-berlin/events';
import { expect, it } from 'vitest';
import { generatedProviders } from '../src/generated-venues/index.js';
import { ReplayInputSchema } from '../src/maintenance/venue-contract.js';
import { digest } from '../src/maintenance/venue-data.js';

const cases = JSON.parse(
  readFileSync(new URL('./fixtures/so36/programme-v1-replay.json', import.meta.url), 'utf8'),
) as { id: string; input: unknown }[];

// Independently checked against the programme navigation, native labels and the selected detail.
const expected: Record<string, { ids: string[]; rejection?: string; dropped?: string }> = {
  'main-and-offsite': { ids: ['102571', '103291', '96641'] },
  'tail-repeat': { ids: ['103403', '103405'] },
  'later-details': { ids: ['100410'] },
  'unexpected-continuation': { ids: [], rejection: 'so36-unexpected-pagination' },
  'membership-http-failure': { ids: ['96641'], rejection: 'source-http-503' },
  'bounded-empty': { ids: [] },
  'navigation-only-main': { ids: ['96641'] },
  'navigation-date-mismatch': { ids: [], rejection: 'so36-detail-required-facts' },
  'one-bad-title': {
    ids: ['100410', '102571', '103403', '103405', '96641'],
    dropped: 'row-dropped-missing-title',
  },
};

it.skipIf(!process.env.GITHUB_ACTIONS && !existsSync('/var/run/docker.sock')).each(cases)(
  'replays admitted SO36: $id',
  async ({ id, input }) => {
    const active = generatedProviders.find((row) => row.slug === 'so36' && row.active);
    expect(active).toBeDefined();
    const { adapter } = await active!.load();
    const { runId, scope, referenceTime, responses } = ReplayInputSchema.parse(input);
    const requests: string[] = [];
    const result = await adapter.collect(
      { runId: RunIdSchema.parse(runId), scope },
      {
        clock: () => referenceTime,
        transport: {
          async get(url, _signal, _budget, representation) {
            const response = responses[requests.length]!;
            requests.push(url);
            expect([url, representation]).toEqual([response.url, response.representation]);
            expect(digest(response.body)).toBe(response.captureHash);
            return {
              url,
              status: response.status,
              contentType: response.contentType,
              body: Buffer.from(response.body),
              attempts: 1,
              ...(response.safePaginationHeaders && {
                safePaginationHeaders: response.safePaginationHeaders,
              }),
              capture: {
                sha256: response.captureHash,
                bodyPath: 'unused',
                provenancePath: 'unused',
              },
            };
          },
        },
      },
    );
    const { ids, rejection, dropped } = expected[id]!;
    expect(requests).toEqual(responses.map(({ url }) => url));
    expect(result.disposition).toBe(rejection ? 'quarantined' : 'accepted');
    const [source] = result.sources;
    expect(source!.observations.map((row) => row.identity.nativePerformanceId)).toEqual(ids);
    const partition = source!.partitions[0]!;
    expect(partition.complete).toBe(!rejection);
    if (rejection || dropped)
      expect(source!.diagnostics.map(({ code }) => code)).toContain(rejection ?? dropped);

    const byId = (nativeId: string) =>
      source!.observations.find((row) => row.identity.nativePerformanceId === nativeId)!;
    if (id === 'main-and-offsite') {
      expect(byId('96641').facts).toMatchObject({
        title: 'UDO BUTTER & DAS TEAM',
        locationIds: ['location:so36'],
        schedule: {
          show: { localDate: '2026-12-05', localTime: '20:00' },
          doors: { localDate: '2026-12-05', localTime: '19:00' },
          end: null,
        },
      });
      expect(byId('102571').facts.locationIds).toEqual([]);
      expect(byId('102571').facts.notices[0]).toMatchObject({
        kind: 'relocation',
        text: 'Verlegt — ACHTUNG: VERLEGT!',
      });
      expect(byId('103291').facts.title).toBe('NACHTFLOHMARKT');
    } else if (id === 'tail-repeat') {
      expect(partition.duplicateCount).toBe(1);
      expect(byId('103403').facts.schedule.show?.localDate).toBe('2027-12-21');
      expect(byId('103405').facts).toMatchObject({
        title: 'ANA LUCÍA',
        schedule: { show: { localDate: '2027-12-22' } },
        locationIds: ['location:so36'],
      });
      expect(byId('103405').eventUrl).toBe(
        'https://www.so36.com/produkte/103405-tickets-ana-lucia-so36-berlin-am-22-12-2027',
      );
      expect(source!.diagnostics.map(({ code }) => code)).toContain('room-fallback');
    } else if (id === 'bounded-empty') {
      expect(partition.termination).toBe('explicit-empty');
    } else if (id === 'navigation-only-main') {
      expect(byId('96641').facts).toMatchObject({
        title: 'UDO BUTTER & DAS TEAM',
        locationIds: ['location:so36'],
        schedule: { show: { localTime: '20:00' }, doors: { localTime: '19:00' } },
      });
    } else if (id === 'membership-http-failure') {
      expect(result.acceptedPartitions).toEqual([]);
    }
  },
  65_000,
);
