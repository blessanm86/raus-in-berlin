import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
const fixtureRoot = new URL('./fixtures/historical-benchmark/', import.meta.url);
const referenceBytes = readFileSync(
  new URL('agent-research/benchmark/live/reference-events-adjudicated.json', fixtureRoot),
);
const reference = JSON.parse(referenceBytes.toString());
const ledger = JSON.parse(readFileSync(new URL('ledger.json', fixtureRoot), 'utf8'));
it('partitions every unmodified archived reference individually without treating current programmes or null fields as a historical replay oracle', () => {
  expect(createHash('sha256').update(referenceBytes).digest('hex')).toBe(
    ledger.historicalReference.sha256,
  );
  expect(ledger.fullHistoricalGraphReplay).toBe(false);
  expect(ledger.counts).toEqual({
    original: 212,
    milestone1: 183,
    futureMaschinenhaus: 29,
    milestone1Matched: 157,
    milestone1RolledOff: 26,
  });
  expect(ledger.rows).toHaveLength(212);
  expect(new Set(ledger.rows.map((r: { referenceRow: string }) => r.referenceRow)).size).toBe(212);
  for (const row of ledger.rows) {
    const [family, index] = row.referenceRow.split(':');
    const old = reference.venues[family].events[Number(index)];
    expect(row.referenceURL).toBe(old.source_url);
    expect(row.establishedFields).toEqual(
      Object.fromEntries(
        ['title', 'date', 'start_time', 'doors_time', 'room', 'status']
          .filter((k) => old[k] !== null && old[k] !== undefined && old[k] !== '')
          .map((k) => [k, old[k]]),
      ),
    );
    expect(row.historicalReplayPerformed).toBe(false);
    expect(row.historicalEvidence.length).toBeGreaterThan(0);
    expect(row.partition).toBe(
      family === 'kesselhaus' && old.room === 'Maschinenhaus'
        ? 'future-maschinenhaus-only'
        : 'milestone-1',
    );
    if (row.disposition === 'matched-dated-accepted-master') {
      expect(row.sourceOccurrenceId).toBeTruthy();
      expect(row.captureHashes.length).toBeGreaterThan(0);
      for (const k of Object.keys(row.establishedFields)) expect(row.fieldChecks[k]).toBeTruthy();
    } else {
      expect(row.acceptedFacts).toBeNull();
      expect(row.sourceOccurrenceId).toBeNull();
    }
  }
  const rolled = ledger.rows.filter(
    (r: { disposition: string }) => r.disposition === 'rolled-off-dated-programme',
  );
  expect(
    rolled.reduce(
      (n: Record<string, number>, r: { family: string }) => ({
        ...n,
        [r.family]: (n[r.family] ?? 0) + 1,
      }),
      {},
    ),
  ).toEqual({ pfefferberg: 11, schokoladen: 7, cassiopeia: 8 });
});
it('retains the exact two cosmetic SHROUDED titles and the original sold-out/move/date/room regression evidence', () => {
  const shrouded = ledger.rows.filter((r: { establishedFields: { title: string } }) =>
    r.establishedFields.title.startsWith('SHROUDED'),
  );
  expect(shrouded).toHaveLength(2);
  for (const row of shrouded) {
    expect(row.establishedFields.title).toBe('SHROUDED +++ Premiere am 6. November +++');
    expect(row.acceptedFacts.title).toBe(row.establishedFields.title);
  }
  for (const id of ['-OtmWYPKHQMvGKaNU91a', '-OqAiMZ-_uoRuoI0OUKN', '-P2vwZKKXRC1khyyNe5w']) {
    const row = ledger.rows.find((r: { joinKey: string }) => r.joinKey === id);
    expect(row.acceptedFacts.availability).toBe('sold_out');
    expect(row.fieldChecks.status).toBe('positive-status-preserved');
  }
  const changes = [
    ['schokoladen', '7882', 'reschedule'],
    ['kesselhaus', '-Ot8eAezRGAibrJvevaC', 'relocation'],
    ['kesselhaus', '-OfdKrL7T0EkgDeoSd6-', 'relocation'],
    ['kesselhaus', '-OyIYw1adArOdmuBAYkK', 'reschedule'],
  ];
  for (const [family, id, kind] of changes) {
    const row = ledger.rows.find(
      (r: { family: string; joinKey: string }) => r.family === family && r.joinKey === id,
    );
    expect(row.acceptedFacts.notices.some((n: { kind: string }) => n.kind === kind)).toBe(true);
  }
  const timeChanges = ledger.rows.flatMap(
    (r: {
      referenceRow: string;
      reviewedDifferences: { field: string; reference: string; accepted: string }[];
    }) =>
      r.reviewedDifferences
        .filter((c) => c.field === 'start_time')
        .map((c) => ({ row: r.referenceRow, from: c.reference, to: c.accepted })),
  );
  expect(timeChanges).toEqual([
    { row: 'kesselhaus:16', from: '20:00', to: '19:00' },
    { row: 'kesselhaus:22', from: '20:00', to: '19:00' },
  ]);
  expect(
    ledger.rows.filter(
      (r: { family: string; establishedFields: { room?: string } }) =>
        r.family === 'heimathafen' && !('room' in r.establishedFields),
    ),
  ).toHaveLength(6);
});

it('replays all 26 rolled-off rows through current real parsers from original archived bytes with network denied and no invented detail closure', async () => {
  const { mkdtemp, readFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const directory = await mkdtemp(join(tmpdir(), 'milestone-historical-'));
  try {
    const output = join(directory, 'partial.json');
    await promisify(execFile)(
      process.execPath,
      [
        fileURLToPath(new URL('../acceptance/milestone-historical-partial.mjs', import.meta.url)),
        fileURLToPath(fixtureRoot),
        output,
      ],
      { timeout: 10000, env: { PATH: process.env.PATH ?? '' } },
    );
    const proof = JSON.parse(await readFile(output, 'utf8'));
    expect(proof.rows).toHaveLength(26);
    expect(proof.networkRequests).toBe(0);
    expect(proof.detailBodiesInvented).toBe(0);
    expect(proof.fullHistoricalGraphReplay).toBe(false);
    expect(proof.sourceCoverageAccepted).toBe(false);
    expect(proof.schokoladenTerminationDiagnostic).toBe('nonsequential-next-link');
    expect(
      proof.rows.reduce((counts: Record<string, number>, r: { referenceRow: string }) => {
        const family = r.referenceRow.split(':')[0]!;
        counts[family] = (counts[family] ?? 0) + 1;
        return counts;
      }, {}),
    ).toEqual({ pfefferberg: 11, schokoladen: 7, cassiopeia: 8 });
    const reading = proof.rows.find((r: { joinKey: string }) => r.joinKey === '8004');
    expect(reading.actual).toMatchObject({
      date: '2026-10-18',
      start_time: '20:00',
      doors_time: '19:00',
    });
    for (const row of ledger.rows.filter(
      (r: { disposition: string }) => r.disposition === 'rolled-off-dated-programme',
    )) {
      expect(row.historicalFieldProof).not.toBeNull();
      const current = proof.rows.find(
        (r: { referenceRow: string }) => r.referenceRow === row.referenceRow,
      );
      expect(current.actual).toEqual(row.historicalFieldProof.actual);
      expect(current.checkedPositiveFields).toEqual(row.historicalFieldProof.checkedPositiveFields);
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 15000);
