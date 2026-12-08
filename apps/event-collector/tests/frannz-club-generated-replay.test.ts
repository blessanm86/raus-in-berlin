import { existsSync, readFileSync } from 'node:fs';
import { RunIdSchema } from '@raus-in-berlin/events';
import { expect, it, vi } from 'vitest';
import oracle from '../../../evals/venue-behaviour/frannz-oracle.json' with { type: 'json' };
import { generatedProviders } from '../src/generated-venues/index.js';
import { ReplayInputSchema } from '../src/maintenance/venue-contract.js';
import { canonical, digest } from '../src/maintenance/venue-data.js';

const { cases } = JSON.parse(
  readFileSync(new URL('./fixtures/frannz-club/programme-v1-replay.json', import.meta.url), 'utf8'),
) as {
  cases: {
    id: string;
    input: unknown;
    accepted: boolean;
    expectedDrop: number;
    expectedSourceHash: string;
  }[];
};

const expectedRows = new Map([
  [oracle.training.id, oracle.training.rows],
  [oracle.heldOut.id, oracle.heldOut.rows],
  [
    oracle.wrongWeekday.id,
    oracle.training.rows.filter(([id]) => id !== oracle.wrongWeekday.droppedId),
  ],
]);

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

    const drops = source.diagnostics.filter((d) => d.code === 'row-dropped-missing-date');
    expect(drops).toHaveLength(expectedDrop);
    for (const drop of drops) {
      expect(drop.evidence[0]).toMatchObject({
        locator: id === 'berlin-midnight' ? 'row:1' : 'row:8',
        captureHash: responses[0]!.captureHash,
      });
    }
    const rows = expectedRows.get(id);
    if (rows) {
      expect(
        source.observations
          .map(({ identity, facts: { schedule, title } }) => [
            identity.nativePerformanceId,
            schedule.show?.localDate,
            schedule.show?.localTime,
            title,
          ])
          .sort(),
      ).toEqual([...rows].sort());
      expect(source.scopeComplete).toBe(true);
      expect(source.partitions).toMatchObject([
        { complete: true, termination: 'source-end', recordCount: rows.length },
      ]);
    } else if (id === 'missing-termination' || id === 'unexpected-pagination') {
      expect(source.scopeComplete).toBe(false);
      expect(source.scopeEvidence).toEqual([]);
      expect(source.observations).toEqual([]);
    }

    // The frozen outcome uses the authored source version, which an engine-only repin preserves.
    expect(
      digest(canonical({ ...source, adapterVersion: bundle.registry.sources[0]!.adapterVersion })),
    ).toBe(expectedSourceHash);
  },
  65_000,
);
