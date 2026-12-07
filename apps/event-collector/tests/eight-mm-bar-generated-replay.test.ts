import { existsSync, readFileSync } from 'node:fs';
import { RunIdSchema, SourceOutcomeSchema } from '@raus-in-berlin/events';
import { expect, it } from 'vitest';
import { generatedProviders } from '../src/generated-venues/index.js';
import { ReplayInputSchema } from '../src/maintenance/venue-contract.js';
import { digest } from '../src/maintenance/venue-data.js';

const cases = JSON.parse(
  readFileSync(
    new URL('./fixtures/eight-mm-bar/programme-v1-replay.json', import.meta.url),
    'utf8',
  ),
) as { id: string; input: unknown; expected: unknown }[];

it.skipIf(!process.env.GITHUB_ACTIONS && !existsSync('/var/run/docker.sock')).each(cases)(
  'replays the installed 8MM Bar programme: $id',
  async ({ input, expected }) => {
    const registration = generatedProviders.find(
      (row) => row.slug === 'eight-mm-bar' && row.active,
    );
    expect(registration, 'active 8MM Bar installation').toBeDefined();
    const { adapter, registry } = await registration!.load();
    const { runId, scope, referenceTime, responses } = ReplayInputSchema.parse(input);
    const source = SourceOutcomeSchema.parse(expected);
    const requests: string[] = [];
    const result = await adapter.collect(
      { runId: RunIdSchema.parse(runId), scope },
      {
        clock: () => referenceTime,
        transport: {
          async get(url, _signal, _budget, representation) {
            const response = responses[requests.length];
            requests.push(url);
            expect(response?.url).toBe(url);
            expect(response?.representation).toBe(representation);
            expect(digest(response!.body)).toBe(response!.captureHash);
            return {
              url,
              status: response!.status,
              contentType: response!.contentType,
              body: Buffer.from(response!.body),
              attempts: 1,
              capturedAt: response!.fetchedAt!,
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
    expect(result.disposition).toBe(source.status === 'success' ? 'accepted' : 'quarantined');
    expect(result.sources).toEqual([
      { ...source, adapterVersion: registry.sources[0]!.adapterVersion },
    ]);
  },
  65_000,
);
