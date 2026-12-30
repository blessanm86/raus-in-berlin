import { existsSync, readFileSync } from 'node:fs';
import { ProviderResultSchema, SourceOutcomeSchema } from '@raus-in-berlin/events';
import { expect, it } from 'vitest';
import { activeRepair } from '../acceptance/active-repair.js';
import { deriveIndependentRepairExpectation } from '../acceptance/independent-repair-expectation.js';
import { replayCases } from '../acceptance/venue-acceptance.js';
import { digest } from '../dist/maintenance/venue-data.js';

const { recipe, controls, publicFixture } = activeRepair;
const synthetic = controls.find(({ id }) => id === 'synthetic-wrapper-rename')!;
const contradiction = controls.find(({ id }) => id === 'synthetic-wrapper-contradiction')!;
const renamedBody = synthetic.input.responses[0]!.body;
const oldBody = renamedBody.replace(
  'class="bka-spielplan-row event-wrapper-v2"',
  'class="bka-spielplan-row event-wrapper"',
);

it('pins a successor-only fixture at the installed public replay path', () => {
  const { bytes, sha256, path } = publicFixture;
  expect(recipe.installed.registry.providers[0]!.fixturePaths).toContain(path);
  expect(digest(bytes)).toBe(sha256);
  const installed = JSON.parse(readFileSync(new URL(`../${path}`, import.meta.url), 'utf8'));
  const staged = JSON.parse(bytes.toString());
  expect(staged.slice(0, installed.length)).toEqual(installed);
  expect(new Set(staged.map(({ id }: { id: string }) => id)).size).toBe(staged.length);
  expect(staged.slice(-2)).toMatchObject(
    [synthetic, contradiction].map(({ id, input }) => ({ id, input })),
  );
});

const priorInventory = {
  body: oldBody,
  scope: synthetic.input.scope,
  observations: synthetic.expected.observations,
};

it('reverses only class tokens, leaving matching text and other attribute values intact', () => {
  const withDecoys = (body: string) =>
    body
      .replace(
        'class="bka-spielplan-row ',
        `title='class="event-wrapper-v2"' class="bka-spielplan-row `,
      )
      .replace('Synthetic late show', 'Synthetic event-wrapper-v2');
  expect(
    recipe.corroborateInventory(
      { ...priorInventory, body: withDecoys(oldBody) },
      { body: withDecoys(renamedBody), scope: synthetic.input.scope },
    ),
  ).toEqual({ normalized: withDecoys(oldBody), retainedNativeIds: new Set(['900001']) });
});

it('normalizes an unseen version across rows but refuses mixed pages', () => {
  const { input, expected } = controls.find(({ split }) => split === 'held-out')!;
  const body = input.responses[0]!.body;
  const prior = { body, scope: input.scope, observations: expected.observations };
  const marker = 'class="bka-spielplan-row event-wrapper';
  const v3 = body.replaceAll(marker + '"', marker + '-v3"');
  expect(recipe.corroborateInventory(prior, { body: v3, scope: input.scope })).toEqual({
    normalized: body,
    retainedNativeIds: new Set(['4402']),
  });
  for (const mixed of [
    v3.replace(marker + '-v3"', marker + '-v2"'),
    v3.replace(marker + '-v3"', marker + '"'),
  ]) {
    expect(() => recipe.corroborateInventory(prior, { body: mixed, scope: input.scope })).toThrow(
      'Unsupported programme inventory',
    );
  }
});

it.each([
  ['unrelated token', 'event-wrapper-v2', 'programme-wrapper'],
  ['leading zero', 'event-wrapper-v2', 'event-wrapper-v02'],
  ['zero version', 'event-wrapper-v2', 'event-wrapper-v0'],
  ['version above the bound', 'event-wrapper-v2', 'event-wrapper-v10000'],
  ['mixed tokens', 'event-wrapper-v2', 'event-wrapper-v2 event-wrapper'],
  ['duplicate class attribute', 'data-tid=', 'class="event-wrapper" data-tid='],
  ['new identity', 'data-tid="900001"', 'data-tid="900002"'],
  ['contradictory month', 'data-tid=', 'data-month="month202611" data-tid='],
  ['changed date', 'data-eventdate="20261218"', 'data-eventdate="20261219"'],
  ['missing month', '</a></div><main>', '</a><a href="#month202701">January</a></div><main>'],
  ['implicit card close', '</a></div></section>', '</a></section>'],
  ['missing footer end', '</footer>', ''],
  ['next page', '<footer>', '<footer><a rel="next" href="?page=2">Next</a>'],
])('refuses %s instead of normalizing an unproved inventory', (_, before, after) => {
  expect(() =>
    recipe.corroborateInventory(priorInventory, {
      body: renamedBody.replace(before, after),
      scope: synthetic.input.scope,
    }),
  ).toThrow('Unsupported programme inventory');
});

function graph(body: string, runId: string, referenceTime: string, accepted: boolean) {
  const { input: template } = synthetic;
  const captureHash = digest(body);
  const input = {
    ...template,
    runId,
    referenceTime,
    responses: [
      { ...template.responses[0]!, body, captureHash, fetchedAt: referenceTime, attempts: 1 },
    ],
  };
  const source = SourceOutcomeSchema.parse(
    JSON.parse(
      JSON.stringify(accepted ? synthetic.expected : contradiction.expected, (key, value) => {
        if (key === 'runId' || key === 'lastConfirmedRunId') return runId;
        if (key === 'captureHash') return captureHash;
        if (key === 'adapterVersion') return recipe.installed.registry.sources[0]!.adapterVersion;
        if (
          ['startedAt', 'finishedAt', 'firstSeenAt', 'lastSeenAt', 'lastConfirmedAt'].includes(key)
        )
          return referenceTime;
        return value;
      }),
    ),
  );
  return {
    input,
    report: ProviderResultSchema.parse({
      schemaVersion: 1,
      providerId: recipe.installed.bundle.providerId,
      runId,
      requestedScope: input.scope,
      startedAt: referenceTime,
      finishedAt: referenceTime,
      disposition: accepted ? 'accepted' : 'quarantined',
      health: accepted ? 'healthy' : 'degraded',
      acceptedPartitions: accepted
        ? [{ sourceId: source.sourceId, partitionId: source.partitions[0]!.id }]
        : [],
      reasons: source.diagnostics,
      sources: [source],
    }),
  };
}

it.skipIf(!process.env.GITHUB_ACTIONS && !existsSync('/var/run/docker.sock'))(
  'reproduces the v12 layout failure and derives recovered facts on the genuine renamed body',
  async () => {
    const prior = graph(oldBody, 'run:bka-synthetic-pre-rename', '2026-12-07T04:00:00.000Z', true);
    const failure = (body: string) =>
      graph(body, synthetic.input.runId, synthetic.input.referenceTime, false);
    const failed = failure(renamedBody);
    await replayCases(recipe.installed, [
      ...controls
        .filter(({ id }) => id !== synthetic.id)
        .map(({ id, input, expected }) => ({ id, input, expected })),
      { id: 'prior', input: prior.input, expected: prior.report.sources[0] },
      { id: 'failed', input: failed.input, expected: failed.report.sources[0] },
    ]);
    await expect(deriveIndependentRepairExpectation(recipe, { prior, failed })).resolves.toEqual({
      status: 'derived',
      input: failed.input,
      expectedFailure: failed.report.sources[0],
      expectation: {
        kind: 'value',
        value: {
          source: synthetic.expected,
          requests: [{ url: recipe.entry, kind: 'page', representation: 'html', reason: null }],
        },
      },
    });
    await expect(
      deriveIndependentRepairExpectation(recipe, {
        prior,
        failed: failure(renamedBody.replace('Synthetic late show', 'Synthetic new title')),
      }),
    ).resolves.toEqual({ status: 'parked', reason: 'incumbent-corroboration' });
  },
  60_000,
);
