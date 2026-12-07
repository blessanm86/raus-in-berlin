import { existsSync, readFileSync } from 'node:fs';
import { RunIdSchema } from '@raus-in-berlin/events';
import { expect, it, vi } from 'vitest';
import { generatedProviders } from '../src/generated-venues/index.js';
import { ReplayInputSchema } from '../src/maintenance/venue-contract.js';
import { canonical, digest } from '../src/maintenance/venue-data.js';
import { expectedFieldTierHash } from './generated-field-tier-oracles.js';

const cases = JSON.parse(
  readFileSync(new URL('./fixtures/monarch/programme-v2-replay.json', import.meta.url), 'utf8'),
) as { id: string; input: unknown; expectedSourceHash: string; accepted: boolean }[];

// The required hosted CI lane has a pinned Docker isolate. Never run the worker directly.
it.skipIf(!process.env.GITHUB_ACTIONS && !existsSync('/var/run/docker.sock')).each(cases)(
  'replays admitted Monarch: $id',
  async ({ input, expectedSourceHash, accepted }) => {
    const current =
      generatedProviders.find((row) => row.slug === 'monarch' && row.active) ??
      generatedProviders.find(
        (row) => row.slug === 'monarch' && row.version === 'monarch-programme-v2',
      );
    expect(current, 'qualified Monarch installation').toBeDefined();
    const { adapter, registry } = await current!.load();
    const { runId, sourceId, scope, referenceTime, responses, previous } =
      ReplayInputSchema.parse(input);
    const get = vi.fn(
      async (url: string, _signal: unknown, _budget: unknown, representation: unknown) => {
        expect(url).toBe('https://kottimonarch.de/programm.php');
        expect(representation).toBe('html');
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
    // Compare all source facts, diagnostics and evidence, using the authored fixture version.
    expect(
      digest(canonical({ ...outcome.sources[0], adapterVersion: 'monarch-programme-v2' })),
    ).toBe(expectedFieldTierHash(current!.version, expectedSourceHash));
  },
  65_000,
);
