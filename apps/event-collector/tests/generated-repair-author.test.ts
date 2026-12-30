import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { canonical, createMaintenanceStore, digest } from '../src/maintenance/candidates.js';
import { simulateGeneratedRepairAuthor } from '../src/maintenance/generated-repair-author.js';
import {
  liveGeneratedRepairJournalKey,
  type GeneratedRepairJournalStore,
} from '../src/maintenance/generated-repair-budget.js';
import { exposureNanoUsd } from '../src/models/budget.js';
import {
  fakeRepairJournal,
  fakeRepairTransport,
  syntheticRepairPricing,
} from './helpers/generated-repair.js';

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'generated-repair-'));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

it('preserves a coordinator reservation across restarts and refuses a stale writer', async () => {
  const { coordinatorJournal } = createRequire(import.meta.url)(
    '../../../scripts/collection/coordinator-journal.mjs',
  ) as { coordinatorJournal(file: string): GeneratedRepairJournalStore };
  const file = join(root, 'journal.json');
  const first = coordinatorJournal(file);
  const key = liveGeneratedRepairJournalKey;
  await expect(first.get(key, 100)).rejects.toMatchObject({ code: 'ENOENT' });
  await writeFile(file, 'initial', { mode: 0o600 });
  const original = await first.get(key, 100);
  const reserved = Buffer.from('reserved');
  expect(await first.compareAndSwap(key, reserved, original!.etag)).toBe(true);
  const restarted = coordinatorJournal(file);
  expect(await restarted.compareAndSwap(key, Buffer.from('stale'), original!.etag)).toBe(false);
  expect((await restarted.get(key, 100))?.bytes).toEqual(reserved);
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
function setup(fake = fakeRepairTransport(), journal = fakeRepairJournal()) {
  const launch = async (
    review = approval('fixture'),
    extra: Partial<Parameters<typeof simulateGeneratedRepairAuthor>[0]> = {},
  ) =>
    simulateGeneratedRepairAuthor({
      store: createMaintenanceStore(
        join(await mkdtemp(join(root, 'runner-')), '.local/event-collector/maintenance/objects'),
      ),
      journalStore: journal.runner(),
      fakeTransport: fake.fetcher,
      decision: 'parser-layout',
      approval: review,
      approvedHash: digest(canonical(review)),
      ...extra,
    });
  return { ...fake, launch, journal };
}
const completions = (calls: string[]) =>
  calls.filter((call) => call === '/api/v1/chat/completions');

it('skips healthy runs and refuses private fields or unreviewed edits before any SDK call', async () => {
  const { calls, journal, launch } = setup();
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
  expect(journal.state.reads).toBe(0);
});

it('refuses to initialize a missing or invalid journal from a runner', async () => {
  for (const initial of [null, '{}']) {
    const { journal, calls, launch } = setup(fakeRepairTransport(), fakeRepairJournal(initial));
    await expect(launch()).rejects.toThrow();
    expect(calls).toEqual([]);
    expect(journal.state.writes).toBe(0);
  }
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

it('keeps the incident cap across months and the month cap across contending incidents', async () => {
  const { journal, calls, launch } = setup(fakeRepairTransport({ cost: null }));
  let clock = () => new Date('2098-01-31T23:59:59Z');
  for (let attempt = 1; attempt <= 4; attempt++)
    await expect(launch(approval('same incident', attempt), { clock })).resolves.toMatchObject({
      status: 'accounting-hold',
    });
  for (let n = 0; n < 6; n++) await launch(approval(`other:${n}`, 1, '5000000000'), { clock });
  readSameRevision(journal);
  const results = await Promise.allSettled(
    [7, 8].map((n) => launch(approval(`other:${n}`, 1, '5000000000'), { clock })),
  );
  expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  expect(results.filter((r) => r.status === 'rejected').map((r) => r.reason.message)).toEqual([
    'UTC month budget exhausted',
  ]);
  expect(journal.state.conflicts).toBe(1);
  expect(completions(calls)).toHaveLength(11);
  expect(journal.ledgers().reduce((total, ledger) => total + exposureNanoUsd(ledger), 0n)).toBe(
    40_000_000_000n,
  );
  clock = () => new Date('2098-02-01T00:00:00Z');
  await expect(launch(approval('new month', 1, '5000000000'), { clock })).resolves.toMatchObject({
    status: 'accounting-hold',
  });
  await expect(launch(approval('same incident', 5), { clock })).rejects.toThrow(
    'Incident budget exhausted',
  );
  expect(completions(calls)).toHaveLength(12);
});

function readSameRevision(journal: ReturnType<typeof fakeRepairJournal>) {
  let readers = 0;
  let release!: () => void;
  const both = new Promise<void>((resolve) => {
    release = resolve;
  });
  journal.state.beforeRead = async () => {
    if (++readers === 2) {
      journal.state.beforeRead = undefined;
      release();
    }
    await both;
  };
}

it('lets only one isolated runner dispatch a duplicate after both read the same revision', async () => {
  const { calls, journal, launch } = setup();
  const review = approval('same delivery');
  readSameRevision(journal);
  const results = await Promise.allSettled([launch(review), launch(review)]);
  expect(results.filter((r) => r.status === 'fulfilled')).toEqual([
    { status: 'fulfilled', value: expect.objectContaining({ status: 'candidate' }) },
  ]);
  expect(results.filter((r) => r.status === 'rejected').map((r) => r.reason.message)).toEqual([
    'Duplicate repair delivery',
  ]);
  expect(journal.state.conflicts).toBe(1);
  expect(journal.ledgers()[0]?.attempts).toMatchObject([
    { state: 'settled', knownNanoUsd: '250000000' },
  ]);
  await expect(launch(review)).rejects.toThrow('Duplicate repair delivery');
  expect(completions(calls)).toHaveLength(1);
});

it('does not lose another incident when independent settlements race', async () => {
  const journal = fakeRepairJournal();
  let completions = 0;
  let release!: () => void;
  const both = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { launch } = setup(
    fakeRepairTransport({
      async onCompletion() {
        if (++completions === 2) {
          readSameRevision(journal);
          release();
        }
        await both;
      },
    }),
    journal,
  );
  const results = await Promise.all([launch(approval('first')), launch(approval('second'))]);
  expect(results.map((r) => r.status)).toEqual(['candidate', 'candidate']);
  expect(journal.state.conflicts).toBeGreaterThanOrEqual(1);
  expect(journal.ledgers().map((l) => l.attempts[0]?.knownNanoUsd)).toEqual([
    '250000000',
    '250000000',
  ]);
});

it.each(['reserve-ack-lost', 'settlement-not-written', 'settlement-ack-lost'] as const)(
  'fails closed across runner restarts after %s',
  async (fault) => {
    const journal = fakeRepairJournal();
    const { launch, calls } = setup(fakeRepairTransport(), journal);
    const review = approval('interrupted');
    if (fault === 'settlement-not-written') {
      journal.state.beforeWrite = ({ incidents }) => {
        if (incidents[0]?.ledger.attempts[0]?.state === 'settled') throw Error('Lost write');
      };
    } else {
      journal.state.afterWrite = ({ incidents }) => {
        const expected = fault === 'reserve-ack-lost' ? 'reserved' : 'settled';
        if (incidents[0]?.ledger.attempts[0]?.state === expected)
          throw Error('Lost acknowledgement');
      };
    }
    if (fault === 'reserve-ack-lost')
      await expect(launch(review)).rejects.toThrow('Private R2 write failed');
    else await expect(launch(review)).resolves.toMatchObject({ status: 'accounting-hold' });
    expect(journal.ledgers()[0]?.attempts[0]?.state).toBe(
      fault === 'settlement-ack-lost' ? 'settled' : 'reserved',
    );
    expect(journal.state.writes).toBe(fault === 'settlement-ack-lost' ? 2 : 1);
    journal.state.beforeWrite = journal.state.afterWrite = undefined;
    await expect(launch(review)).rejects.toThrow('Duplicate repair delivery');
    if (fault !== 'settlement-ack-lost') {
      await expect(launch(approval('interrupted', 2))).rejects.toThrow(
        'Prior repair settlement is unconfirmed',
      );
      const other = setup(fakeRepairTransport({ keyRemaining: 2 }), journal);
      await expect(other.launch(approval('different incident'))).rejects.toThrow(
        'Repair key headroom unavailable',
      );
      expect(completions(other.calls)).toHaveLength(0);
    }
    expect(completions(calls)).toHaveLength(fault === 'reserve-ack-lost' ? 0 : 1);
  },
);

it('counts free HTTP rejections but excludes a confirmed stop before dispatch', async () => {
  let status = 400;
  const { launch, calls, journal } = setup(
    fakeRepairTransport({
      complete: () =>
        Response.json({ error: { code: status, message: 'fixture rejection' } }, { status }),
    }),
  );
  const review = approval('attempt count');
  await expect(
    launch(
      { ...review, validUntil: '2026-01-03T00:00:00Z' },
      { clock: () => new Date('2026-01-02T00:00:00Z') },
    ),
  ).resolves.toMatchObject({ status: 'rejected', receipt: { charge: 'not-dispatched' } });
  for (const attempt of [2, 3, 4, 5, 6]) {
    status = attempt % 2 === 0 ? 400 : 429;
    await expect(launch({ ...review, attempt })).resolves.toMatchObject({
      status: 'rejected',
      receipt: { charge: 'known' },
    });
  }
  await expect(launch({ ...review, attempt: 7 })).rejects.toThrow(
    'Incident attempt limit exhausted',
  );
  expect(exposureNanoUsd(journal.ledgers()[0]!)).toBe(0n);
  expect(completions(calls)).toHaveLength(5);
});

it('blocks a fourth identical failure, retaining ambiguous error responses as unknown', async () => {
  const { launch, calls, journal } = setup(
    fakeRepairTransport({
      complete: () =>
        Response.json(
          { error: { code: 429, message: 'rejected' }, id: 'gen-ambiguous' },
          { status: 429 },
        ),
    }),
  );
  for (const attempt of [1, 2, 3])
    await expect(launch(approval('same failure', attempt))).resolves.toMatchObject({
      status: 'accounting-hold',
    });
  await expect(launch(approval('same failure', 4))).rejects.toThrow(
    'Identical repair failure limit exhausted',
  );
  expect(exposureNanoUsd(journal.ledgers()[0]!)).toBe(3_750_000_000n);
  expect(completions(calls)).toHaveLength(3);
});

it('records a charge overrun and blocks new authorizations across incidents', async () => {
  const { launch, journal, calls } = setup(fakeRepairTransport({ cost: 1.5 }));
  await expect(launch(approval('overrun'))).resolves.toMatchObject({ status: 'accounting-hold' });
  expect(exposureNanoUsd(journal.ledgers()[0]!)).toBe(1_500_000_000n);
  await expect(launch(approval('unrelated'))).rejects.toThrow(
    'Shared repair journal needs attention',
  );
  expect(completions(calls)).toHaveLength(1);
});
