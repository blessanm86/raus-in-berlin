import { existsSync, readFileSync } from 'node:fs';
import { RunIdSchema } from '@raus-in-berlin/events';
import { expect, it, vi } from 'vitest';
import { generatedProviders } from '../src/generated-venues/index.js';
import { ReplayInputSchema } from '../src/maintenance/venue-contract.js';
import { canonical, digest } from '../src/maintenance/venue-data.js';
import { expectedFieldTierHash } from './generated-field-tier-oracles.js';

const cases = JSON.parse(
  readFileSync(
    new URL('./fixtures/huxleys-neue-welt/programme-v1-replay.json', import.meta.url),
    'utf8',
  ),
) as { id: string; input: unknown; expectedSourceHash: string; accepted: boolean }[];

it.skipIf(!process.env.GITHUB_ACTIONS && !existsSync('/var/run/docker.sock')).each(cases)(
  'replays admitted Huxleys: $id',
  async ({ input, expectedSourceHash, accepted }) => {
    const current = generatedProviders.find(
      (row) => row.slug === 'huxleys-neue-welt' && row.active,
    );
    expect(current, 'qualified Huxleys installation').toBeDefined();
    const { adapter, registry } = await current!.load();
    const { runId, sourceId, scope, referenceTime, responses, previous } =
      ReplayInputSchema.parse(input);
    const get = vi.fn(async (url: string, _signal: unknown, _budget: unknown, accept: unknown) => {
      expect(url).toBe('https://huxleysneuewelt.de/events');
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
    expect(outcome.sources[0]!.adapterVersion).toBe(adapterVersion);
    // The oracle used independent facts from the saved programme, not this adapter's output.
    expect(
      digest(
        canonical({ ...outcome.sources[0], adapterVersion: 'huxleys-neue-welt-programme-v1' }),
      ),
    ).toBe(expectedFieldTierHash(current!.version, expectedSourceHash));
  },
  65_000,
);
