import { existsSync, readFileSync } from 'node:fs';
import { RunIdSchema } from '@raus-in-berlin/events';
import { expect, it } from 'vitest';
import { generatedProviders } from '../src/generated-venues/index.js';
import { ReplayInputSchema } from '../src/maintenance/venue-contract.js';
import { canonical, digest } from '../src/maintenance/venue-data.js';
import { expectedFieldTierHash } from './generated-field-tier-oracles.js';

const cases = JSON.parse(
  readFileSync(new URL('./fixtures/metropol/replay.json', import.meta.url), 'utf8'),
) as {
  id: string;
  input: unknown;
  expectedSourceHash: string;
  accepted: boolean;
  recordCount: number;
}[];

it.skipIf(!process.env.GITHUB_ACTIONS && !existsSync('/var/run/docker.sock')).each(cases)(
  'replays admitted Metropol: $id',
  async ({ input, expectedSourceHash, accepted, recordCount }) => {
    const current = generatedProviders.find((row) => row.slug === 'metropol' && row.active);
    expect(current, 'qualified Metropol installation').toBeDefined();
    const { adapter, registry } = await current!.load();
    const { runId, sourceId, scope, referenceTime, responses, previous } =
      ReplayInputSchema.parse(input);
    const requested: string[] = [];
    const adapterVersion = registry.sources[0]!.adapterVersion;
    const outcome = await adapter.collect(
      { runId: RunIdSchema.parse(runId), scope },
      {
        clock: () => referenceTime,
        transport: {
          async get(url, _signal, _budget, representation) {
            const response = responses[requested.length]!;
            requested.push(url);
            expect(url).toBe(response.url);
            expect(representation).toBe('html');
            expect(digest(response.body)).toBe(response.captureHash);
            return {
              url,
              status: response.status,
              contentType: response.contentType,
              body: Buffer.from(response.body),
              attempts: 1,
              capture: {
                sha256: response.captureHash,
                bodyPath: 'unused',
                provenancePath: 'unused',
              },
            };
          },
        },
        ...(previous && {
          previousSources: new Map([[sourceId, { ...previous, adapterVersion }]]),
        }),
      },
    );
    expect(requested).toEqual(responses.map((response) => response.url));
    expect(outcome.disposition).toBe(accepted ? 'accepted' : 'quarantined');
    expect(outcome.sources).toHaveLength(1);
    const source = outcome.sources[0]!;
    expect(source.observations).toHaveLength(recordCount);
    expect(source.adapterVersion).toBe(adapterVersion);
    expect(digest(canonical({ ...source, adapterVersion: 'metropol-programme-v1' }))).toBe(
      expectedFieldTierHash(current!.version, expectedSourceHash),
    );
  },
  65_000,
);
