import { existsSync, readFileSync } from 'node:fs';
import { RunIdSchema } from '@raus-in-berlin/events';
import { expect, it, vi } from 'vitest';
import { generatedProviders } from '../src/generated-venues/index.js';
import { ReplayInputSchema } from '../src/maintenance/venue-contract.js';
import { canonical, digest } from '../src/maintenance/venue-data.js';

const cases = JSON.parse(
  readFileSync(
    new URL('./fixtures/madame-claude/programme-v1-replay.json', import.meta.url),
    'utf8',
  ),
) as {
  id: string;
  input: unknown;
  accepted: boolean;
  expectedSourceHash: string;
  expectedIds: string[];
  diagnostics: string[];
}[];

it.skipIf(!process.env.GITHUB_ACTIONS && !existsSync('/var/run/docker.sock')).each(cases)(
  'replays installed Madame Claude programme: $id',
  async ({ input, accepted, expectedSourceHash, expectedIds, diagnostics }) => {
    const entry = generatedProviders.find((item) => item.slug === 'madame-claude' && item.active);
    expect(entry).toBeDefined();
    const { adapter, bundle } = await entry!.load();
    const { runId, scope, referenceTime, responses } = ReplayInputSchema.parse(input);
    const requested: string[] = [];
    const get = vi.fn(async (url: string, _signal: unknown, _budget: unknown, accept: unknown) => {
      const response = responses[requested.length]!;
      requested.push(url);
      expect(url).toBe(response.url);
      expect(accept).toBe(response.representation);
      expect(digest(response.body)).toBe(response.captureHash);
      return {
        url,
        status: response.status,
        contentType: response.contentType,
        body: Buffer.from(response.body),
        attempts: 1,
        ...(response.safePaginationHeaders && {
          safePaginationHeaders: response.safePaginationHeaders,
        }),
        capture: { sha256: response.captureHash, bodyPath: 'unused', provenancePath: 'unused' },
      };
    });
    const outcome = await adapter.collect(
      { runId: RunIdSchema.parse(runId), scope },
      { transport: { get }, clock: () => referenceTime },
    );
    expect(requested).toEqual(responses.map((r) => r.url));
    expect(outcome.disposition).toBe(accepted ? 'accepted' : 'quarantined');
    const source = outcome.sources[0]!;
    expect(source.observations.map((row) => row.identity.nativePerformanceId)).toEqual(expectedIds);
    expect(
      source.diagnostics.map((d) => d.code).filter((code) => code !== 'room-fallback'),
    ).toEqual(diagnostics);
    expect(
      digest(canonical({ ...source, adapterVersion: bundle.registry.sources[0]!.adapterVersion })),
    ).toBe(expectedSourceHash);
  },
  65_000,
);
