import { existsSync, readFileSync } from 'node:fs';
import { RunIdSchema } from '@raus-in-berlin/events';
import { expect, it } from 'vitest';
import { generatedProviders } from '../src/generated-venues/index.js';
import { ReplayInputSchema } from '../src/maintenance/venue-contract.js';
import { canonical, digest } from '../src/maintenance/venue-data.js';

const cases = JSON.parse(
  readFileSync(
    new URL('./fixtures/kantine-am-berghain/programme-v1-replay.json', import.meta.url),
    'utf8',
  ),
) as {
  id: string;
  input: unknown;
  accepted: boolean;
  diagnostics: string[];
  expectedSourceHash: string;
}[];

it.skipIf(!process.env.GITHUB_ACTIONS && !existsSync('/var/run/docker.sock')).each(cases)(
  'replays the installed Kantine programme: $id',
  async ({ input, accepted, diagnostics, expectedSourceHash }) => {
    const registration = generatedProviders.find(
      (row) => row.active && row.slug === 'kantine-am-berghain',
    );
    expect(registration, 'active Kantine installation').toBeDefined();
    const { adapter, bundle, registry } = await registration!.load();
    const { runId, referenceTime, scope, responses } = ReplayInputSchema.parse(input);
    expect(responses).toHaveLength(1);
    const response = responses[0]!;
    const requests: string[] = [];
    const result = await adapter.collect(
      { runId: RunIdSchema.parse(runId), scope },
      {
        clock: () => referenceTime,
        transport: {
          async get(url, _signal, _budget, representation) {
            requests.push(url);
            if (requests.length !== 1 || url !== response.url || representation !== 'html') {
              throw Error('unexpected replay request');
            }
            return {
              url: response.url,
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
      },
    );
    expect(requests).toEqual([response.url]);
    expect(digest(response.body)).toBe(response.captureHash);
    expect(result.disposition).toBe(accepted ? 'accepted' : 'quarantined');
    expect(result.sources).toHaveLength(1);
    const source = result.sources[0]!;
    expect(source.diagnostics.map(({ code }) => code)).toEqual(diagnostics);
    expect(source.adapterVersion).toBe(registry.sources[0]!.adapterVersion);
    // The frozen graph uses the bundle version, not the hosted helper-derived version.
    expect(
      digest(canonical({ ...source, adapterVersion: bundle.registry.sources[0]!.adapterVersion })),
    ).toBe(expectedSourceHash);
  },
  65_000,
);
