import { existsSync, readFileSync } from 'node:fs';
import { RunIdSchema } from '@raus-in-berlin/events';
import { expect, it, vi } from 'vitest';
import { generatedProviders } from '../src/generated-venues/index.js';
import { ReplayInputSchema } from '../src/maintenance/venue-contract.js';
import { canonical, digest } from '../src/maintenance/venue-data.js';

const { cases, filters } = JSON.parse(
  readFileSync(new URL('./fixtures/frannz-club/programme-v1-replay.json', import.meta.url), 'utf8'),
) as {
  cases: {
    id: string;
    input: unknown;
    accepted: boolean;
    expectedDrop: number;
    expectedSourceHash: string;
  }[];
  filters: { month: string; ids: string[] }[];
};

it.skipIf(!process.env.GITHUB_ACTIONS && !existsSync('/var/run/docker.sock')).each(cases)(
  'replays admitted Frannz Club: $id',
  async ({ id, input, accepted, expectedDrop, expectedSourceHash }) => {
    const entry = generatedProviders.find((item) => item.slug === 'frannz-club' && item.active);
    expect(entry).toBeDefined();
    const { adapter, bundle, registry } = await entry!.load();
    const { runId, sourceId, scope, referenceTime, responses, previous } =
      ReplayInputSchema.parse(input);
    const get = vi.fn(async (url: string, _signal: unknown, _budget: unknown, accept: unknown) => {
      expect(url).toBe('https://frannz.eu/');
      expect(accept).toBe('html');
      const [response] = responses;
      expect(response!.url).toBe(url);
      expect(digest(response!.body)).toBe(response!.captureHash);
      return {
        url,
        status: response!.status,
        contentType: response!.contentType,
        body: Buffer.from(response!.body),
        attempts: 1,
        capture: { sha256: response!.captureHash, bodyPath: 'unused', provenancePath: 'unused' },
      };
    });
    const adapterVersion = registry.sources[0]!.adapterVersion;
    const outcome = await adapter.collect(
      { runId: RunIdSchema.parse(runId), scope },
      {
        transport: { get },
        clock: () => referenceTime,
        ...(previous && {
          previousSources: new Map([[sourceId, { ...previous, adapterVersion }]]),
        }),
      },
    );
    expect(get).toHaveBeenCalledTimes(1);
    expect(outcome.disposition).toBe(accepted ? 'accepted' : 'quarantined');
    expect(outcome.sources).toHaveLength(1);
    const source = outcome.sources[0]!;
    expect(source.adapterVersion).toBe(adapterVersion);
    // The frozen oracle uses the authored source version, which an engine-only repin preserves.
    expect(
      digest(canonical({ ...source, adapterVersion: bundle.registry.sources[0]!.adapterVersion })),
    ).toBe(expectedSourceHash);

    const drops = source.diagnostics.filter((d) => d.code === 'row-dropped-missing-date');
    expect(drops).toHaveLength(expectedDrop);
    for (const drop of drops) {
      expect(drop.evidence[0]).toMatchObject({
        locator: id === 'berlin-midnight' ? 'row:1' : 'row:8',
        captureHash: responses[0]!.captureHash,
      });
    }
    if (id === 'filter-groups-and-date-shapes' || id === 'late-tail-and-inbound-move') {
      const ids = source.observations.map((row) => row.identity.nativePerformanceId);
      // Independently observed IDs from the venue's explicit MM-YY filter responses.
      for (const filter of filters) {
        const matching = source.observations.filter((row) =>
          row.facts.schedule.show?.localDate.startsWith(`${filter.month}-`),
        );
        expect(matching.map((row) => row.identity.nativePerformanceId).sort()).toEqual(
          filter.ids.filter((post) => ids.includes(post)).sort(),
        );
      }
    }
  },
  65_000,
);
