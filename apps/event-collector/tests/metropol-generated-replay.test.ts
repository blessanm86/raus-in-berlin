import { existsSync, readFileSync } from 'node:fs';
import { RunIdSchema } from '@raus-in-berlin/events';
import { expect, it } from 'vitest';
import { generatedProviders } from '../src/generated-venues/index.js';
import { ReplayInputSchema } from '../src/maintenance/venue-contract.js';
import { canonical, digest } from '../src/maintenance/venue-data.js';
import { expectedFieldTierHash } from './generated-field-tier-oracles.js';

const needsDocker = !process.env.GITHUB_ACTIONS && !existsSync('/var/run/docker.sock');
const cases = JSON.parse(
  readFileSync(new URL('./fixtures/metropol/replay.json', import.meta.url), 'utf8'),
) as {
  id: string;
  input: unknown;
  expectedSourceHash: string;
  accepted: boolean;
  recordCount: number;
}[];

async function replay(input: unknown) {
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
  expect(outcome.sources).toHaveLength(1);
  const source = outcome.sources[0]!;
  expect(source.adapterVersion).toBe(adapterVersion);
  return { outcome, source, version: current!.version };
}

it.skipIf(needsDocker).each(cases)(
  'replays admitted Metropol: $id',
  async ({ input, expectedSourceHash, accepted, recordCount }) => {
    const { outcome, source, version } = await replay(input);
    expect(outcome.disposition).toBe(accepted ? 'accepted' : 'quarantined');
    expect(source.observations).toHaveLength(recordCount);
    expect(digest(canonical({ ...source, adapterVersion: 'metropol-programme-v1' }))).toBe(
      expectedFieldTierHash(version, expectedSourceHash),
    );
  },
  65_000,
);

const changes = JSON.parse(
  readFileSync(new URL('./fixtures/metropol/change-wording.json', import.meta.url), 'utf8'),
) as {
  id: string;
  edits: { response: number; before: string; after: string }[];
  notice: string | null;
}[];

it.skipIf(needsDocker).each(changes)(
  'replays Metropol move: $id',
  async ({ edits, notice }) => {
    const input = ReplayInputSchema.parse(cases[0]!.input);
    for (const { response, before, after } of edits) {
      const capture = input.responses[response]!;
      expect(capture.body.split(before)).toHaveLength(2);
      capture.body = capture.body.replace(before, () => after);
      capture.captureHash = digest(capture.body);
    }
    const { outcome, source } = await replay(input);
    expect(outcome.disposition).toBe('accepted');
    expect(source.observations).toHaveLength(notice ? 7 : 6);
    const moved = source.observations.find(({ facts }) => facts.title === 'SPITE / EMMURE');
    if (notice) {
      expect(moved?.facts.schedule.show?.localDate).toBe('2027-02-05');
      expect(moved?.facts.locationIds).toEqual(['location:metropol']);
      expect(moved?.facts.notices).toMatchObject([{ text: notice }]);
    } else {
      expect(moved).toBeUndefined();
      expect(
        source.diagnostics.filter(({ code }) => code === 'row-dropped-missing-date'),
      ).toHaveLength(1);
    }
  },
  65_000,
);
