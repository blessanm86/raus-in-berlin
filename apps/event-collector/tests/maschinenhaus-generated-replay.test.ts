import { existsSync, readFileSync } from 'node:fs';
import { RunIdSchema } from '@raus-in-berlin/events';
import { expect, it } from 'vitest';
import { generatedProviders } from '../src/generated-venues/index.js';
import { ReplayInputSchema } from '../src/maintenance/venue-contract.js';
import { canonical, digest } from '../src/maintenance/venue-data.js';
import { expectedFieldTierHash } from './generated-field-tier-oracles.js';

const cases = JSON.parse(
  readFileSync(
    new URL('./fixtures/maschinenhaus/programme-v1-replay.json', import.meta.url),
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
  'replays the installed Maschinenhaus graph: $id',
  async ({ id, input, accepted, diagnostics, expectedSourceHash }) => {
    const registration = generatedProviders.find(
      (row) => row.active && row.slug === 'maschinenhaus',
    );
    expect(registration, 'admitted Maschinenhaus installation').toBeDefined();
    const { adapter, registry } = await registration!.load();
    const { runId, scope, referenceTime, responses } = ReplayInputSchema.parse(input);
    const requests: string[] = [];
    const outcome = await adapter.collect(
      { runId: RunIdSchema.parse(runId), scope },
      {
        clock: () => referenceTime,
        transport: {
          async get(url, _signal, _budget, representation) {
            const response = responses[requests.length];
            requests.push(url);
            expect(url).toBe(response?.url);
            expect(representation).toBe(response?.representation);
            expect(digest(response!.body)).toBe(response!.captureHash);
            return {
              url: response!.url,
              status: response!.status,
              contentType: response!.contentType,
              body: Buffer.from(response!.body),
              attempts: response!.attempts ?? 1,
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
    expect(outcome.disposition).toBe(accepted ? 'accepted' : 'quarantined');
    expect(outcome.sources).toHaveLength(1);
    const source = outcome.sources[0]!;
    expect(source.adapterVersion).toBe(registry.sources[0]!.adapterVersion);
    const expectedHash = expectedFieldTierHash(registration!.version, expectedSourceHash);
    expect(source.diagnostics.map(({ code }) => code)).toEqual(
      id === 'training-joint-active-and-inactive' && expectedHash !== expectedSourceHash
        ? [...diagnostics, 'unrecognized-status-notice']
        : diagnostics,
    );
    expect(digest(canonical({ ...source, adapterVersion: 'maschinenhaus-programme-v1' }))).toBe(
      expectedHash,
    );
  },
  65_000,
);
