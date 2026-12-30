import { execFile } from 'node:child_process';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { canonical, createMaintenanceStore, digest } from '../src/maintenance/candidates.js';
import { simulateGeneratedRepairAuthor } from '../src/maintenance/generated-repair-author.js';
import { exposureNanoUsd, readBudgetLedger } from '../src/models/budget.js';
import { fakeRepairTransport, syntheticRepairPricing } from './helpers/generated-repair.js';

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'generated-repair-'));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const approval = (incident: string, attempt = 1, fixedNanoUsd = '1250000000') => ({
  incidentKey: digest(incident),
  attempt,
  suiteHash: 'a'.repeat(64),
  reviewedBy: 'offline-test',
  validUntil: '2099-01-01T00:00:00Z',
  publicEvidence: {
    diagnostic: 'missing-month',
    disclosure: 'reviewed-public-only',
    excerpt: '<div>Public excerpt</div>',
    incumbentParser: 'export function transition() {}',
  },
  pricing: { ...syntheticRepairPricing, fixedNanoUsd },
});
function setup(fake = fakeRepairTransport()) {
  const storeDirectory = join(root, '.local/event-collector/maintenance/objects');
  const common = {
    ledgerDirectory: join(root, 'ledgers'),
    store: createMaintenanceStore(storeDirectory),
    fakeTransport: fake.fetcher,
  };
  const launch = (
    review = approval('fixture'),
    extra: Partial<Parameters<typeof simulateGeneratedRepairAuthor>[0]> = {},
  ) =>
    simulateGeneratedRepairAuthor({
      ...common,
      decision: 'parser-layout',
      approval: review,
      approvedHash: digest(canonical(review)),
      ...extra,
    });
  const directory = join(common.ledgerDirectory, 'generated-repair-simulation');
  return { ...fake, launch, directory, storeDirectory, ...common };
}
const completions = (calls: string[]) =>
  calls.filter((call) => call === '/api/v1/chat/completions');

it('skips healthy runs and refuses private fields or unreviewed edits before any SDK call', async () => {
  const { calls, directory, launch } = setup();
  const review = approval('fixture');
  await expect(launch(review, { decision: 'healthy', approval: undefined })).resolves.toEqual({
    status: 'skipped',
  });
  await expect(
    launch({
      ...review,
      publicEvidence: { ...review.publicEvidence, coldBody: 'private' },
    } as typeof review),
  ).rejects.toThrow(/coldBody/);
  await expect(launch(review, { approvedHash: digest('other review') })).rejects.toThrow(
    /approval/,
  );
  expect(calls).toEqual([]);
  await expect(readdir(directory)).rejects.toMatchObject({ code: 'ENOENT' });
});

it('requires independent account and non-resetting repair-key headroom before completion', async () => {
  for (const [fake, reason] of [
    [
      fakeRepairTransport({ account: 10, accountUsage: 8.7500000001, keyRemaining: 20 }),
      /Account credit/,
    ],
    [fakeRepairTransport({ account: 20, keyRemaining: 1.2499999999 }), /Repair key headroom/],
    [fakeRepairTransport({ account: null }), { statusCode: 403 }],
    [fakeRepairTransport({ managementKey: true }), /repair key/],
    [fakeRepairTransport({ keyReset: 'monthly' }), /repair key/],
    [fakeRepairTransport({ keyRemaining: null }), /repair key/],
  ] as const) {
    const { launch, calls } = setup(fake);
    if (reason instanceof RegExp) await expect(launch()).rejects.toThrow(reason);
    else await expect(launch()).rejects.toMatchObject(reason);
    expect(completions(calls)).toEqual([]);
  }
  const { launch, calls } = setup(fakeRepairTransport({ account: 1.25, keyRemaining: 1.25 }));
  await expect(launch()).resolves.toMatchObject({
    status: 'candidate',
    receipt: { origin: 'synthetic', productionEligible: false, charge: 'known' },
  });
  expect(calls).toEqual(['/api/v1/credits', '/api/v1/key', '/api/v1/chat/completions']);
});

it('retains an uncertain cross-incident debit even after both balances are queried again', async () => {
  const { launch, calls } = setup(
    fakeRepairTransport({ cost: null, account: 2, keyRemaining: 20 }),
  );
  await expect(launch(approval('first'))).resolves.toMatchObject({ status: 'accounting-hold' });
  await expect(launch(approval('second'))).rejects.toThrow('Account credit unavailable');
  expect(calls).toEqual([
    '/api/v1/credits',
    '/api/v1/key',
    '/api/v1/chat/completions',
    '/api/v1/credits',
    '/api/v1/key',
  ]);
});

it('retains charges but does not return a candidate when the actual model or provider differs', async () => {
  const badProvider = setup(fakeRepairTransport({ provider: 'Another provider' }));
  const badModel = setup(fakeRepairTransport({ responseModel: 'anthropic/claude-sonnet-5.5' }));
  await expect(badProvider.launch(approval('provider'))).resolves.toMatchObject({
    status: 'rejected',
    receipt: { charge: 'known' },
  });
  await expect(badModel.launch(approval('model'))).resolves.toMatchObject({
    status: 'rejected',
    receipt: { charge: 'known' },
  });
});

it('aggregates real journal reservations across contending callers for both caps', async () => {
  const { directory, calls, launch } = setup(fakeRepairTransport({ cost: null }));
  let clock = () => new Date('2098-01-31T23:59:59Z');
  const race = (reviews: ReturnType<typeof approval>[]) =>
    Promise.allSettled(reviews.map((r) => launch(r, { clock })));
  function assertRace(results: Awaited<ReturnType<typeof race>>, held: number, reason: string) {
    expect(results.filter((r) => r.status === 'fulfilled').map((r) => r.value.status)).toEqual(
      Array(held).fill('accounting-hold'),
    );
    for (const rejection of results.filter((r) => r.status === 'rejected'))
      expect(rejection.reason.message).toBe(reason);
  }
  const sameIncident = await race(
    Array.from({ length: 5 }, (_, i) => approval('same incident', i + 1)),
  );
  assertRace(sameIncident, 4, 'Incident budget exhausted');
  const differentIncidents = await race(
    Array.from({ length: 8 }, (_, i) => approval(`other:${i}`, 1, '5000000000')),
  );
  assertRace(differentIncidents, 7, 'UTC month budget exhausted');
  expect(completions(calls)).toHaveLength(11);
  const names = (await readdir(directory)).filter((name) => /^[a-f0-9]{64}\.json$/.test(name));
  const ledgers = await Promise.all(names.map((name) => readBudgetLedger(join(directory, name))));
  const same = ledgers.find(
    (ledger) => ledger?.runId === `generated-repair:${digest('same incident')}`,
  )!;
  expect(exposureNanoUsd(same)).toBe(5_000_000_000n);
  expect(ledgers.reduce((total, ledger) => total + exposureNanoUsd(ledger!), 0n)).toBe(
    40_000_000_000n,
  );
  clock = () => new Date('2098-02-01T00:00:00Z');
  await expect(launch(approval('new month', 1, '5000000000'), { clock })).resolves.toMatchObject({
    status: 'accounting-hold',
  });
  const unused = [1, 2, 3, 4, 5].find((n) =>
    same.attempts.every((row) => row.identity.attemptId !== `${same.runId}:${n}`),
  )!;
  await expect(launch(approval('same incident', unused), { clock })).rejects.toThrow(
    'Incident budget exhausted',
  );
  expect(completions(calls)).toHaveLength(12);
});

it('does not dispatch a duplicate delivery when independent processes share storage', async () => {
  const { ledgerDirectory, storeDirectory } = setup();
  const review = approval('same delivery');
  const script = `
    import { simulateGeneratedRepairAuthor } from ${JSON.stringify(import.meta.resolve('../dist/maintenance/generated-repair-author.js'))};
    import { createMaintenanceStore } from ${JSON.stringify(import.meta.resolve('../dist/maintenance/candidates.js'))};
    import { fakeRepairTransport } from ${JSON.stringify(import.meta.resolve('./helpers/generated-repair.ts'))};
    globalThis.fetch = () => { throw Error('Network forbidden'); };
    const fake = fakeRepairTransport({ cost: null });
    const [ledgerDirectory, storeDirectory, approval, approvedHash] = process.argv.slice(1);
    try {
      const result = await simulateGeneratedRepairAuthor({ decision: 'parser-layout', ledgerDirectory,
        store: createMaintenanceStore(storeDirectory), approval: JSON.parse(approval), approvedHash, fakeTransport: fake.fetcher });
      process.stdout.write(JSON.stringify({ status: result.status, calls: fake.calls }));
    } catch (error) {
      process.stdout.write(JSON.stringify({ status: error.message, calls: fake.calls }));
    }
  `;
  const run = () =>
    promisify(execFile)(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        script,
        ledgerDirectory,
        storeDirectory,
        JSON.stringify(review),
        digest(canonical(review)),
      ],
      { env: {}, timeout: 15_000 },
    );
  const reports = (await Promise.all([run(), run()])).map(({ stdout }) => JSON.parse(stdout));
  expect(reports).toEqual(
    expect.arrayContaining([
      { status: 'Duplicate repair delivery', calls: [] },
      {
        status: 'accounting-hold',
        calls: ['/api/v1/credits', '/api/v1/key', '/api/v1/chat/completions'],
      },
    ]),
  );
});
