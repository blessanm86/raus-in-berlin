import { existsSync, readFileSync } from 'node:fs';
import { RunIdSchema } from '@raus-in-berlin/events';
import { expect, it, vi } from 'vitest';
import { generatedProviders } from '../src/generated-venues/index.js';
import { ReplayInputSchema } from '../src/maintenance/venue-contract.js';
import { canonical, digest } from '../src/maintenance/venue-data.js';
import { expectedFieldTierHash } from './generated-field-tier-oracles.js';

const cases = JSON.parse(
  readFileSync(new URL('./fixtures/mikropol/programme-replay.json', import.meta.url), 'utf8'),
) as { id: string; input: unknown; accepted: boolean; expectedSourceHash: string }[];

it.skipIf(!process.env.GITHUB_ACTIONS && !existsSync('/var/run/docker.sock')).each(cases)(
  'replays installed Mikropol: $id',
  async ({ input, accepted, expectedSourceHash }) => {
    const current = generatedProviders.find((row) => row.slug === 'mikropol' && row.active);
    expect(current, 'qualified Mikropol installation').toBeDefined();
    const { adapter, registry } = await current!.load();
    const { runId, sourceId, scope, referenceTime, responses, previous } =
      ReplayInputSchema.parse(input);
    const get = vi.fn(
      async (url: string, _signal: unknown, _budget: unknown, representation: unknown) => {
        const [response] = responses;
        expect(url).toBe('https://mikropol-berlin.de/events/');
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
    // The oracle includes normalized facts, locators, provenance, identity and source diagnostics.
    expect(
      digest(canonical({ ...outcome.sources[0], adapterVersion: 'mikropol-programme-v1' })),
    ).toBe(expectedFieldTierHash(current!.version, expectedSourceHash));
  },
  65_000,
);
