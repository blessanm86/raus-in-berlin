import { existsSync, readFileSync } from 'node:fs';
import { RunIdSchema } from '@raus-in-berlin/events';
import { expect, it } from 'vitest';
import { generatedProviders } from '../src/generated-venues/index.js';
import { ReplayInputSchema } from '../src/maintenance/venue-contract.js';
import { canonical, digest } from '../src/maintenance/venue-data.js';

const cases = JSON.parse(
  readFileSync(new URL('./fixtures/hole44/programme-v1-replay.json', import.meta.url), 'utf8'),
) as {
  id: string;
  input: unknown;
  expectedSourceHash: string;
  accepted: boolean;
  recordCount: number;
  diagnosticCodes: string[];
}[];

it.skipIf(!process.env.GITHUB_ACTIONS && !existsSync('/var/run/docker.sock')).each(cases)(
  'replays the admitted HOLE44 programme: $id',
  async ({ input, expectedSourceHash, accepted, recordCount, diagnosticCodes }) => {
    const entry = generatedProviders.find((row) => row.slug === 'hole44' && row.active);
    expect(entry, 'active HOLE44 generated installation').toBeDefined();
    const { adapter, registry } = await entry!.load();
    const { runId, scope, referenceTime, responses } = ReplayInputSchema.parse(input);
    const requested: string[] = [];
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
      },
    );
    expect(requested).toEqual(responses.map(({ url }) => url));
    expect(outcome.disposition).toBe(accepted ? 'accepted' : 'quarantined');
    expect(outcome.sources).toHaveLength(1);
    const source = outcome.sources[0]!;
    expect(source.observations).toHaveLength(recordCount);
    expect([...new Set(source.diagnostics.map(({ code }) => code))]).toEqual(diagnosticCodes);
    expect(source.adapterVersion).toBe(registry.sources[0]!.adapterVersion);
    expect(digest(canonical({ ...source, adapterVersion: 'hole44-programme-v1' }))).toBe(
      expectedSourceHash,
    );
  },
  65_000,
);
