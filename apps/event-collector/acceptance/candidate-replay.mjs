// Explicit synthetic OS acceptance only; ordinary test discovery never executes this.
import { readFile, writeFile } from 'node:fs/promises';
import { z } from 'zod';
import {
  AdapterVersionSchema,
  CandidateSchema,
  canonical,
  createMaintenanceStore,
  digest,
  FixtureSuiteSchema,
  freezeFixtureSuite,
  InvestigationSchema,
  prepareGeneration,
  PromotionSchema,
  ReplaySchema,
  replayCandidate,
  retainCandidate,
  reviewPromotion,
} from '../dist/maintenance/candidates.js';
const [configFile, compilerDirectory, directory, reportFile] = process.argv.slice(2);
if (!configFile || !compilerDirectory || !directory || !reportFile)
  throw new Error(
    'Provide config, compiler lib directory, shared ignored store and new report path',
  );
const config = JSON.parse(await readFile(configFile, 'utf8')),
  store = createMaintenanceStore(directory),
  now = () => new Date().toISOString();
const output = z.strictObject({
  title: z.string(),
  date: z.string(),
  time: z.string(),
  room: z.string(),
  status: z.enum(['scheduled', 'cancelled']),
  notes: z.array(z.string()),
  pages: z.number().int(),
  complete: z.boolean(),
});
const cases = [];
for (const [index, split] of [
  'training',
  'held-out',
  'changed-layout',
  'previous-good',
].entries()) {
  const value = {
    title: split === 'held-out' ? 'HELDOUT-ANSWER-NOT-A-MODEL-INPUT' : `Synthetic ${index}`,
    date: '2026-11-01',
    time: '20:00',
    room: 'fixture-room',
    status: split === 'previous-good' ? 'cancelled' : 'scheduled',
    notes: ['literal moved-room notice', 'doors19:00'],
    pages: 2,
    complete: true,
  };
  const body = canonical(split === 'changed-layout' ? { programme: value } : value);
  cases.push({
    id: `fixture_${index}`,
    productionGroup: `production_${index}`,
    split,
    features: ['discovery', 'pagination', 'rooms', 'status', 'change-notes', 'time'],
    bodyHash: await store.put(body),
    sourceUrl: `https://example.test/programme?eventdate_id=${index}`,
    expectation: { kind: 'value', value },
  });
}
cases.push({
  id: 'unsupported_layout',
  productionGroup: 'unsupported',
  split: 'changed-layout',
  features: [],
  bodyHash: await store.put('unsupported synthetic layout'),
  sourceUrl: 'https://example.test/unsupported',
  expectation: { kind: 'reject' },
});
const suiteHash = await freezeFixtureSuite(
  store,
  FixtureSuiteSchema.parse({
    schemaVersion: 1,
    kind: 'fixture-suite',
    version: 'synthetic-suite-v1',
    sourceId: 'source:synthetic-repair',
    adapterContract:
      'Pure parse returns captured full facts or throws on unsupported layout. No production source approval.',
    outputSchema: z.toJSONSchema(output),
    cases,
  }),
);
const investigationHash = await store.save(InvestigationSchema, {
  schemaVersion: 1,
  kind: 'investigation',
  id: 'synthetic-investigation',
  sourceId: 'source:synthetic-repair',
  originatingRunId: 'run:synthetic-repair',
  evidenceHashes: [cases[0].bodyHash],
  cause: 'parser-layout',
  diagnosis: 'Explicit synthetic layout probe, no actual venue incident.',
  investigatedBy: 'SYNTHETIC-ACCEPTANCE-NOT-HUMAN-ADJUDICATION',
  investigatedAt: now(),
});
const prepared = await prepareGeneration(store, {
  suiteHash,
  investigationHash,
  promptVersion: 'synthetic-prompt-v1',
  settings: { model: 'NO-MODEL-CALL' },
  trainingFailures: { fixture_0: { error: 'synthetic missing title' } },
});
if (canonical(prepared.request).includes('HELDOUT-ANSWER'))
  throw new Error('Held-out answer leaked');
const goodCode = `export function parse(input: {fixtureId:string;body:string}): unknown {const root: unknown = JSON.parse(input.body); if(typeof root === 'object' && root !== null && 'programme' in root) return root.programme; return root;}`;
const regressionCode = `export function parse(input: {fixtureId:string;body:string}): unknown {const root = JSON.parse(input.body) as Record<string,unknown>; const value = ('programme' in root ? root['programme'] : root) as Record<string,unknown>; value['status']='scheduled';return value;}`;
const badCode = `export function parse(input: {fixtureId:string;body:string}): number {return input.body;}`;
const candidates = [];
for (const [version, code] of [
  ['good-v1', goodCode],
  ['regression-v1', regressionCode],
  ['bad-types-v1', badCode],
]) {
  const candidateHash = await retainCandidate(store, {
    version,
    envelopeHash: prepared.envelopeHash,
    origin: 'synthetic',
    rawOutput: JSON.stringify({ schemaVersion: 1, language: 'erasable-typescript-module', code }),
    artifact: { language: 'erasable-typescript-module', code },
    attempts: [],
    createdAt: now(),
  });
  const replayHash = await replayCandidate(store, {
    candidateHash,
    approvedSuiteHash: suiteHash,
    compilerDirectory,
    isolation: config,
    output,
    now,
  });
  candidates.push({
    version,
    candidateHash,
    replayHash,
    candidate: await store.load(candidateHash, CandidateSchema),
    replay: await store.load(replayHash, ReplaySchema),
  });
}
const previousArtifact = {
  language: 'erasable-typescript-module',
  codeHash: await store.put(
    'export function parse(): never {throw new Error("prior synthetic fixture parser")}',
  ),
};
const priorManifestHash = await store.save(AdapterVersionSchema, {
  schemaVersion: 1,
  kind: 'adapter-version',
  sourceId: 'source:synthetic-repair',
  version: 'prior-v1',
  artifact: previousArtifact,
  scope: 'simulation',
  reviewReference: 'explicit synthetic fixture only',
  reviewedBy: 'SYNTHETIC-NOT-A-HUMAN-REVIEW',
  reviewedAt: now(),
});
const previousAdapter = {
    version: 'prior-v1',
    artifact: previousArtifact,
    manifestHash: priorManifestHash,
  },
  review = {
    mode: 'simulation',
    reviewerKind: 'simulation',
    reviewer: 'SYNTHETIC-NOT-HUMAN-APPROVAL',
    reviewedAt: now(),
    reason: 'Exercise explicit promotion manifest only; never production eligible.',
    evidenceHash: await store.put('SYNTHETIC-REVIEW-SIMULATION-NO-PRODUCTION-APPROVAL'),
    attestation:
      'I reviewed this exact candidate, fixture suite, replay and prior adapter; promote this version.',
  };
const promotionHash = await reviewPromotion(store, {
  candidateHash: candidates[0].candidateHash,
  replayHash: candidates[0].replayHash,
  approvedSuiteHash: suiteHash,
  adapterVersion: 'synthetic-new-v1',
  previousAdapter,
  review,
});
let regressionPromotionBlocked = false;
try {
  await reviewPromotion(store, {
    candidateHash: candidates[1].candidateHash,
    replayHash: candidates[1].replayHash,
    approvedSuiteHash: suiteHash,
    adapterVersion: 'MUST-NOT-PROMOTE',
    previousAdapter,
    review,
  });
} catch {
  regressionPromotionBlocked = true;
}
const promotion = await store.load(promotionHash, PromotionSchema),
  priorPreserved =
    digest(await store.blob(previousArtifact.codeHash)) === previousArtifact.codeHash;
const passed =
  candidates[0].replay.outcome === 'passed' &&
  candidates[1].replay.outcome === 'rejected' &&
  candidates[1].replay.results.some((r) => r.split === 'previous-good' && !r.passed) &&
  candidates[2].replay.outcome === 'rejected' &&
  candidates[2].replay.compilation.status === 'rejected' &&
  regressionPromotionBlocked &&
  priorPreserved &&
  promotion.productionEligible === false;
const report = {
  schemaVersion: 1,
  kind: 'SYNTHETIC-OS-ACCEPTANCE-NO-PAID-MODEL-NO-PRODUCTION-PROMOTION',
  createdAt: now(),
  suiteHash,
  envelopeHash: prepared.envelopeHash,
  candidates,
  promotionHash,
  promotion,
  regressionPromotionBlocked,
  priorPreserved,
  passed,
};
await writeFile(reportFile, JSON.stringify(report, null, 2) + '\n', { flag: 'wx', mode: 0o400 });
console.log(
  JSON.stringify({
    reportFile,
    passed,
    outcomes: candidates.map((c) => ({ version: c.version, outcome: c.replay.outcome })),
    productionEligible: promotion.productionEligible,
  }),
);
process.exitCode = passed ? 0 : 2;
