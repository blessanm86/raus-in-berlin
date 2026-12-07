import { existsSync, readFileSync } from 'node:fs';
import { RunIdSchema } from '@raus-in-berlin/events';
import { expect, it, vi } from 'vitest';
import { generatedProviders } from '../src/generated-venues/index.js';
import { ReplayInputSchema } from '../src/maintenance/venue-contract.js';
import { canonical, digest } from '../src/maintenance/venue-data.js';

const programme = readFileSync(
  new URL('./fixtures/saalchen/holzmarkt-calendar.html', import.meta.url),
  'utf8',
);
const cases = JSON.parse(
  readFileSync(new URL('./fixtures/saalchen/replay.json', import.meta.url), 'utf8'),
) as {
  id: string;
  input: { responses: { body: string | null }[] };
  expectedSourceHash: string;
  accepted: boolean;
}[];

// Replay runs the immutable adapter through the same pinned isolate as collection.
it.skipIf(!process.env.GITHUB_ACTIONS && !existsSync('/var/run/docker.sock')).each(cases)(
  'replays admitted Säälchen: $id',
  async ({ input, expectedSourceHash, accepted }) => {
    const current = generatedProviders.find((row) => row.slug === 'saalchen' && row.active);
    expect(current, 'qualified Säälchen installation').toBeDefined();
    const { adapter, registry } = await current!.load();
    const { runId, sourceId, scope, referenceTime, responses, previous } = ReplayInputSchema.parse({
      ...input,
      responses: input.responses.map((response) => ({
        ...response,
        body: response.body ?? programme,
      })),
    });
    const get = vi.fn(
      async (url: string, _signal: unknown, _budget: unknown, representation: unknown) => {
        const [response] = responses;
        expect(url).toBe('https://www.holzmarkt.com/kalender?no3d=1');
        expect(representation).toBe('html');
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
      },
    );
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
    expect(outcome.sources[0]!.adapterVersion).toBe(adapterVersion);
    expect(
      digest(canonical({ ...outcome.sources[0], adapterVersion: 'saalchen-holzmarkt-v1' })),
    ).toBe(expectedSourceHash);
  },
  65_000,
);
