import { existsSync, readFileSync } from 'node:fs';
import { RunIdSchema } from '@raus-in-berlin/events';
import { expect, it } from 'vitest';
import { generatedProviders } from '../src/generated-venues/index.js';
import { ReplayInputSchema } from '../src/maintenance/venue-contract.js';
import { canonical, digest } from '../src/maintenance/venue-data.js';
import { expectedFieldTierHash } from './generated-field-tier-oracles.js';

const cases = JSON.parse(
  readFileSync(new URL('./fixtures/prachtwerk/programme-v1-replay.json', import.meta.url), 'utf8'),
) as {
  id: string;
  input: unknown;
  expectedSourceHash: string;
  accepted: boolean;
  diagnostics: string[];
}[];

it.skipIf(!process.env.GITHUB_ACTIONS && !existsSync('/var/run/docker.sock')).each(cases)(
  'replays admitted Prachtwerk: $id',
  async ({ input, expectedSourceHash, accepted, diagnostics }) => {
    const current = generatedProviders.find((row) => row.slug === 'prachtwerk' && row.active);
    expect(current, 'qualified Prachtwerk installation').toBeDefined();
    const { adapter, registry } = await current!.load();
    const { runId, sourceId, scope, referenceTime, responses, previous } =
      ReplayInputSchema.parse(input);
    const adapterVersion = registry.sources[0]!.adapterVersion;
    const requests: string[] = [];
    const result = await adapter.collect(
      { runId: RunIdSchema.parse(runId), scope },
      {
        clock: () => referenceTime,
        ...(previous && {
          previousSources: new Map([[sourceId, { ...previous, adapterVersion }]]),
        }),
        transport: {
          async get(url, _signal, _budget, representation) {
            const response = responses[requests.length];
            requests.push(url);
            expect(url).toBe(response?.url);
            expect(representation).toBe(response?.representation);
            expect(digest(response!.body)).toBe(response!.captureHash);
            return {
              url,
              status: response!.status,
              contentType: response!.contentType,
              body: Buffer.from(response!.body),
              attempts: 1,
              capture: {
                sha256: response!.captureHash,
                bodyPath: 'unused',
                provenancePath: 'unused',
              },
            };
          },
        },
      },
    );
    expect(requests).toEqual(responses.map(({ url }) => url));
    expect(result.disposition).toBe(accepted ? 'accepted' : 'quarantined');
    expect(result.sources).toHaveLength(1);
    expect(result.sources[0]!.adapterVersion).toBe(adapterVersion);
    expect(result.sources[0]!.diagnostics.map(({ code }) => code)).toEqual(diagnostics);
    expect(
      digest(canonical({ ...result.sources[0], adapterVersion: 'prachtwerk-programme-v1' })),
    ).toBe(expectedFieldTierHash(current!.version, expectedSourceHash));
  },
  65_000,
);
