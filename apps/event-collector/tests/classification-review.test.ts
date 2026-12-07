import { mkdir, readFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { prepareReview } from '../evals/classification-review/prepare.js';
import {
  loadFrozenPacket,
  readFrozenPacket,
  verifyFrozenPacket,
} from '../evals/classification-review/packet.js';
import {
  applyHumanReview,
  reviewGate,
  writeAdjudication,
} from '../evals/classification-review/adjudicate.js';
import {
  ReferencesSchema,
  SubmissionSchema,
  SelectionSchema,
} from '../evals/classification-review/contracts.js';
import { stableJson } from '../src/storage/master.js';
import { createHash } from 'node:crypto';
import { ClassificationAcceptanceSchema } from '../src/events/classification/sonnet.js';
const sha = (value: string) => createHash('sha256').update(value).digest('hex');
const repo = fileURLToPath(new URL('../../../', import.meta.url));
const packet = await readFrozenPacket();
const frozen = verifyFrozenPacket(packet);
const now = '2026-10-24T16:00:00.000Z';
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
function syntheticSubmission(
  ids = frozen.selection.cases.map((c) => c.id),
  base = frozen.references,
) {
  return {
    schemaVersion: 1,
    packetId: 'classification-review-v1',
    baseReferenceHash: sha(stableJson(base)),
    selectionHash: sha(stableJson(frozen.selection)),
    reviewer: { kind: 'human', name: 'SYNTHETIC TEST ATTESTATION ONLY — no actual human approval' },
    reviewedAt: now,
    decisions: ids.map((id) => ({
      id,
      decision: 'confirm',
      reason: 'Synthetic schema/workflow fixture only; not a real adjudication',
      reference: structuredClone(base.records.find((r) => r.id === id)!.proposed),
    })),
  };
}
describe('pending human classification review preparation', () => {
  it.runIf(process.env.VERIFY_RESTORED_BENCHMARK === '1')(
    'reproduces every frozen derivative and preserves immutable archive inputs/groups/exposed splits',
    async () => {
      expect(await loadFrozenPacket()).toEqual(packet);
      const prepared = await prepareReview(repo);
      for (const [name, value] of Object.entries(prepared.files))
        expect(
          await readFile(
            new URL(`../evals/classification-review/v1/${name}`, import.meta.url),
            'utf8',
          ),
        ).toBe(value);
      expect(prepared.manifest.counts).toMatchObject({
        records: 120,
        selected: 71,
        stratifiedSample: 17,
        primaryMismatchRows: 98,
        heldOutErrorRows: 72,
        protocolFailures: 11,
        sources: 6,
      });
      expect(prepared.references.archiveDatasetHash).toBe(
        'ea340a9ce4f2d3be88b19db0dd0dbe54bfdbf808c408a31da9bfeb47166d29ce',
      );
      expect(
        prepared.references.records.filter((r) => r.split === 'legacy-development'),
      ).toHaveLength(36);
      expect(
        prepared.references.records.filter((r) => r.split === 'legacy-test-exposed'),
      ).toHaveLength(84);
      expect(
        prepared.references.records.every((r) => !r.freshHeldOutEligible && r.review === null),
      ).toBe(true);
      const selected = new Set(prepared.selection.cases.map((c) => c.id));
      const errors = JSON.parse(
        await readFile(
          join(repo, 'agent-research/benchmark/classification/results/held-out-errors.json'),
          'utf8',
        ),
      ) as { id: string }[];
      const failures = JSON.parse(
        await readFile(
          join(repo, 'agent-research/benchmark/classification/failure-audit.json'),
          'utf8',
        ),
      ) as { id: string }[];
      expect([...errors, ...failures].every((e) => selected.has(e.id))).toBe(true);
      expect(prepared.selection.strata.filter((s) => s.name.startsWith('type:'))).toHaveLength(6);
      expect(prepared.selection.strata.filter((s) => s.name.startsWith('genre:'))).toHaveLength(12); // 11 approved genres plus unknown.
      expect(
        prepared.selection.strata.filter((s) => s.name.startsWith('input-mode:')),
      ).toHaveLength(3);
    },
  );
  it('requires available, byte-exact archived evidence before loading the packet for review', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ble41-evidence-'));
    roots.push(root);
    const archiveRoot = pathToFileURL(root + '/');
    await expect(loadFrozenPacket(undefined, archiveRoot)).rejects.toMatchObject({
      code: 'ENOENT',
    });
    const first = frozen.manifest.files[0]!;
    const file = join(root, first.path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, Buffer.alloc(first.bytes));
    await expect(loadFrozenPacket(undefined, archiveRoot)).rejects.toThrow(
      `Archived evidence hash mismatch: ${first.path}`,
    );
  });
  it('ships only blank pending human fields and cannot create model acceptance', () => {
    expect(SubmissionSchema.safeParse(JSON.parse(packet.templateText)).success).toBe(false);
    const gate = reviewGate(frozen.references, packet, now);
    expect(gate.pendingIds).toHaveLength(71);
    expect(gate.humanSpotCheckComplete).toBe(false);
    expect(gate).toMatchObject({
      contractAcceptance: 'blocked',
      thresholdsApproved: false,
      settingsApproved: false,
      paidCanaryApproved: false,
      freshHeldOutRecords: 0,
    });
    expect(ClassificationAcceptanceSchema.safeParse(gate).success).toBe(false);
  });
  it('records explicit supplied human attestation on selected cases without inventing full-corpus review or paid approval', () => {
    const before = stableJson(frozen.references),
      result = applyHumanReview(frozen.references, packet, syntheticSubmission(), now);
    expect(stableJson(frozen.references)).toBe(before);
    expect(result.references.revision).toBe(2);
    expect(result.references.parentHash).toBe(sha(before));
    expect(result.gate).toMatchObject({
      humanSpotCheckComplete: true,
      humanReviewedRecords: 71,
      contractAcceptance: 'blocked',
      paidCanaryApproved: false,
      thresholdsApproved: false,
    });
    expect(result.references.records.filter((r) => r.review === null)).toHaveLength(49);
    expect(ClassificationAcceptanceSchema.safeParse(result).success).toBe(false);
  });
  it('applies an explicit correction with evidence/unknown heads and keeps the old proposal and subsequent revision lineage', () => {
    const id = frozen.selection.cases.find(
      (c) =>
        frozen.references.records.find((r) => r.id === c.id)!.proposed.tags.musicGenres.length > 0,
    )!.id;
    const submission = syntheticSubmission([id]);
    const decision = submission.decisions[0]!;
    decision.decision = 'correct';
    decision.reference.tags.musicGenres = [];
    decision.reference.unknownHeads = ['musicGenres'];
    decision.reference.evidence = decision.reference.evidence.filter(
      (e) => e.head !== 'musicGenres',
    );
    const result = applyHumanReview(frozen.references, packet, submission, now),
      changed = result.references.records.find((r) => r.id === id)!;
    expect(changed.proposed.tags.musicGenres.length).toBeGreaterThan(0);
    expect(changed.review!.reference!.tags.musicGenres).toEqual([]);
    expect(result.changes[0]!.priorReference.tags.musicGenres.length).toBeGreaterThan(0);
    expect(result.gate.humanSpotCheckComplete).toBe(false);
    const secondId = frozen.selection.cases.find((c) => c.id !== id)!.id;
    const later = applyHumanReview(
      result.references,
      packet,
      syntheticSubmission([secondId], result.references),
      now,
    );
    expect(later.references.revision).toBe(3);
    expect(later.references.parentHash).toBe(sha(stableJson(result.references)));
    expect(later.references.records.find((r) => r.id === id)!.review).toEqual(changed.review);
  });
  it('retains disputes as blocking and rejects inferred identity, future timestamps, invented evidence and illegal or mixed-other tags', () => {
    const id = frozen.selection.cases[0]!.id,
      submission = syntheticSubmission([id]);
    const disputed = {
      ...submission,
      decisions: [
        { id, decision: 'dispute', reason: 'Synthetic unresolved boundary', reference: null },
      ],
    };
    expect(applyHumanReview(frozen.references, packet, disputed, now).gate.disputedIds).toEqual([
      id,
    ]);
    expect(() =>
      applyHumanReview(frozen.references, packet, { ...submission, reviewer: null }, now),
    ).toThrow();
    expect(() =>
      applyHumanReview(
        frozen.references,
        packet,
        { ...submission, reviewedAt: '2030-01-01T00:00:00Z' },
        now,
      ),
    ).toThrow();
    const invented = structuredClone(submission);
    invented.decisions[0]!.reference.evidence[0]!.excerpt =
      'Invented synthetic evidence not present in any supplied field';
    expect(() => applyHumanReview(frozen.references, packet, invented, now)).toThrow();
    const illegal = structuredClone(submission);
    (illegal.decisions[0]!.reference.tags.eventTypes as string[]).push('workshop');
    expect(() => applyHumanReview(frozen.references, packet, illegal, now)).toThrow();
    const mixed = structuredClone(submission);
    mixed.decisions[0]!.reference.tags.eventTypes = ['concert', 'other'];
    expect(() => applyHumanReview(frozen.references, packet, mixed, now)).toThrow();
  });
  it('rejects reduced selections and any packet/input/proposal/contract tamper before official completion', () => {
    for (const field of [
      'referenceText',
      'selectionText',
      'templateText',
      'markdown',
      'manifestText',
    ] as const)
      expect(() => verifyFrozenPacket({ ...packet, [field]: packet[field] + ' ' })).toThrow();
    const reduced = JSON.parse(packet.selectionText);
    reduced.cases = reduced.cases.slice(0, 1);
    reduced.strata = [];
    expect(() =>
      reviewGate(frozen.references, { ...packet, selectionText: stableJson(reduced) }, now),
    ).toThrow();
    const bad = structuredClone(frozen.references);
    bad.records[0]!.input.title += ' edited';
    bad.records[0]!.inputHash = sha(stableJson(bad.records[0]!.input));
    expect(() => reviewGate(bad, packet, now)).toThrow();
    const wrongContract = structuredClone(frozen.references);
    wrongContract.contractDigest = 'a'.repeat(64);
    expect(() => reviewGate(wrongContract, packet, now)).toThrow();
    const duplicate = structuredClone(frozen.selection);
    duplicate.cases.push(duplicate.cases[0]!);
    expect(() => SelectionSchema.parse(duplicate)).toThrow();
    const split = structuredClone(frozen.references);
    split.records[1]!.groupId = split.records[0]!.groupId;
    split.records[1]!.split =
      split.records[0]!.split === 'legacy-development'
        ? 'legacy-test-exposed'
        : 'legacy-development';
    expect(() => ReferencesSchema.parse(split)).toThrow();
  });
  it('writes only fresh immutable derivative files and refuses overwriting an existing revision', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ble41-review-'));
    roots.push(root);
    const result = applyHumanReview(
      frozen.references,
      packet,
      syntheticSubmission([frozen.selection.cases[0]!.id]),
      now,
    );
    const directory = await writeAdjudication(root, result),
      before = await readFile(join(directory, 'references.json'), 'utf8');
    await expect(writeAdjudication(root, result)).rejects.toThrow();
    expect(await readFile(join(directory, 'references.json'), 'utf8')).toBe(before);
    expect(
      JSON.parse(await readFile(join(directory, 'adjudication.json'), 'utf8')).parentHash,
    ).toBe(frozen.manifest.referencesHash);
  });
});
