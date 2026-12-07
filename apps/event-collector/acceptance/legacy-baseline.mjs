import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { isBuiltin } from 'node:module';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createLegacyBaselineIsolation,
  IsolationConfigSchema,
  LEGACY_BASELINE_CAPTURE_BYTES,
} from '../dist/maintenance/isolation.js';
import { recordLegacyWorkerReplay, qualifyLegacyWorkerReceipt } from './legacy-worker-receipt.mjs';
import { prepareLegacyReplacementReplay } from './legacy-replacement-replay.mjs';
import { readRecordedLegacyReplay } from './legacy-recorded-suites.mjs';
import { createMaintenanceStore } from '../dist/maintenance/candidates.js';
import { LegacyReplacementBaselineSchema } from '../dist/maintenance/legacy-replacement.js';
import { legacyBundleBuilder } from './legacy-bundle.mjs';
import { canonical, digest } from '../dist/maintenance/venue-data.js';

const [configPath, mode, firstPath, secondPath, thirdPath, ...extra] = process.argv.slice(2);
const candidateMode = mode === '--synthetic-replacement';
const recordedMode = mode === '--recorded-replacement';
const savedMode = mode === '--saved-response';
const preflightMode = mode === '--recorded-preflight';
if (
  !configPath ||
  extra.length ||
  (mode &&
    !(candidateMode && firstPath && !secondPath) &&
    !(savedMode && firstPath && secondPath && !thirdPath) &&
    !(preflightMode && firstPath && secondPath && !thirdPath) &&
    !(recordedMode && firstPath && secondPath && /^[a-f0-9]{64}$/.test(thirdPath)))
) {
  throw new Error(
    'Provide runtime JSON and optionally --synthetic-replacement COMPILER_DIR, --saved-response CASE_JSON RESPONSE_FILE, --recorded-preflight COMPILER_DIR BASELINE_JSON, or --recorded-replacement COMPILER_DIR EVIDENCE_DIRECTORY SUITE_SHA256',
  );
}
const compilerDirectory = candidateMode || recordedMode || preflightMode ? firstPath : undefined;
const root = fileURLToPath(new URL('../../../', import.meta.url));
const baseline = 'b4718b3a25d631bb085dbe3ef928d0da495643a3';
const lock = 'pnpm-lock.yaml';
const fixture = 'apps/event-collector/tests/fixtures/gretchen/cases.json';
const entry = 'apps/event-collector/acceptance/legacy-baseline-entry.ts';
const inventoryHash = '4b46d27d7fde20920696ea62f5a448fe0094464f17a5e4b1b6b9bacf1064c630';
const bundleHash = '82eaa6366e4e26d0622b7fba326d77b7a849f13e70153f2d4912d1c5a48614fa';
const gitEnv = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')),
);
const git = (...args) =>
  execFileSync('git', args, {
    cwd: root,
    env: { ...gitEnv, GIT_NO_REPLACE_OBJECTS: '1' },
    maxBuffer: 4 * 1024 * 1024,
    timeout: 15_000,
  });
const pinned = (path) => git('show', baseline + ':' + path);
const lockHash = digest(pinned(lock));
assert.equal(
  digest(await readFile(join(root, lock))),
  lockHash,
  'Lockfile differs from the approved baseline',
);

async function readSavedCase(casePath, bodyPath) {
  const caseFile = await lstat(casePath);
  const responseFile = await lstat(bodyPath);
  assert(caseFile.isFile() && caseFile.size <= 65_536, 'Invalid saved replay case file');
  assert(
    responseFile.isFile() && responseFile.size <= LEGACY_BASELINE_CAPTURE_BYTES,
    'Saved response exceeds the capture-file bound',
  );
  const caseBytes = await readFile(casePath);
  const response = await readFile(bodyPath);
  assert.equal(response.byteLength, responseFile.size);
  assert.equal(caseBytes.byteLength, caseFile.size);
  const { bodyHash, referenceTime, scope, expected } = JSON.parse(caseBytes);
  assert.equal(digest(response), bodyHash, 'Original captured bytes differ from the saved pin');
  assert.equal(
    expected.captureHash,
    bodyHash,
    'Expected outcome refers to different captured bytes',
  );
  assert(referenceTime && scope, 'Original replay requires the saved run timestamp and scope');
  const html = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(response);
  assert(
    Buffer.from(html, 'utf8').equals(response),
    'Saved response bytes changed during UTF-8 decoding',
  );
  return {
    bodyHash,
    bytes: response.byteLength,
    caseHash: digest(caseBytes),
    referenceTime,
    scope,
    expected,
    html,
  };
}

const savedCase = savedMode ? await readSavedCase(firstPath, secondPath) : null;
const recorded = recordedMode
  ? await readRecordedLegacyReplay(createMaintenanceStore(secondPath), thirdPath)
  : null;
const preflightBaseline = preflightMode
  ? LegacyReplacementBaselineSchema.parse(JSON.parse(await readFile(secondPath, 'utf8')))
  : undefined;
const config = IsolationConfigSchema.parse(JSON.parse(await readFile(configPath, 'utf8')));
const runtime = createLegacyBaselineIsolation(config);
const directory = await mkdtemp(join(tmpdir(), 'legacy-baseline-'));
try {
  const build = legacyBundleBuilder(root, directory, entry);
  let sourceRoot = root;
  if (recordedMode || preflightMode) {
    sourceRoot = join(directory, 'original');
    await mkdir(sourceRoot);
    const archive = git(
      'archive',
      baseline,
      '--',
      'apps/event-collector/src',
      'packages/events/src',
      'package.json',
      'apps/event-collector/package.json',
      'packages/events/package.json',
    );
    execFileSync('tar', ['-xf', '-', '-C', sourceRoot], { input: archive, timeout: 15_000 });
    await mkdir(join(sourceRoot, 'apps/event-collector/acceptance'));
    await writeFile(join(sourceRoot, entry), await readFile(join(root, entry)), { flag: 'wx' });
    for (const path of [
      'node_modules',
      'apps/event-collector/node_modules',
      'packages/events/node_modules',
    ]) {
      await symlink(join(root, path), join(sourceRoot, path), 'dir');
    }
  }
  const {
    bundle,
    metadata: { inputs, outputs },
  } = await build(sourceRoot, 'legacy-baseline');
  assert.equal(
    digest(bundle),
    bundleHash,
    'Compiled baseline bundle differs from the reviewed pin',
  );

  const names = Object.keys(inputs).sort();
  assert(names.length > 0 && names.length <= 1024);
  assert.equal(Object.keys(outputs).length, 1);
  const external = [
    ...new Set(Object.values(outputs).flatMap((out) => out.imports.map((edge) => edge.path))),
  ].sort();
  assert(external.every(isBuiltin), 'An unbundled external dependency is outside the baseline');
  const inventory = [];
  for (const name of names) {
    const physical = resolve(sourceRoot, name);
    const local = relative(sourceRoot, physical);
    const path = local.startsWith('../') ? relative(root, physical) : local;
    const stat = await lstat(physical);
    const dependency = path.startsWith('node_modules/.pnpm/');
    assert(stat.isFile() && stat.size <= 512 * 1024);
    assert(
      dependency ||
        path === entry ||
        path.startsWith('apps/event-collector/src/') ||
        path.startsWith('packages/events/src/'),
    );
    const sha256 = digest(await readFile(physical));
    if (!dependency && path !== entry)
      assert.equal(sha256, digest(pinned(path)), 'Unapproved workspace source ' + path);
    inventory.push({ path, bytes: stat.size, sha256 });
  }

  inventory.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  assert.equal(
    digest(canonical(inventory)),
    inventoryHash,
    'Resolved input inventory differs from the reviewed pin',
  );

  const origin = preflightBaseline ?? recorded?.baseline;
  if (origin) {
    const workspace = inventory.filter(
      (row) => row.path !== entry && !row.path.startsWith('node_modules/'),
    );
    for (const row of workspace) {
      assert.equal(
        digest(git('show', origin.commit + ':' + row.path)),
        row.sha256,
        'Recorded baseline graph drift',
      );
    }
    for (const path of [
      lock,
      'package.json',
      'apps/event-collector/package.json',
      'packages/events/package.json',
    ]) {
      assert.equal(
        digest(git('show', origin.commit + ':' + path)),
        digest(pinned(path)),
        'Recorded baseline manifest drift',
      );
    }
  }

  const tree = git('rev-parse', baseline + '^{tree}')
    .toString()
    .trim();
  const proof = await runtime.verify();
  assert(proof.verified, proof.code);
  const proposal =
    candidateMode || recordedMode || preflightMode
      ? await prepareLegacyReplacementReplay({
          directory,
          root,
          commit: baseline,
          tree,
          inventory,
          pinned,
          build,
          external,
          runtime,
          compilerDirectory,
          recorded,
          preflightBaseline,
        })
      : null;
  const replayBytes = proposal?.bundle ?? bundle;
  const replayHash = digest(replayBytes);
  if (proposal)
    assert.notEqual(replayHash, bundleHash, 'Replacement must change staged executable bytes');

  const original = pinned(fixture);
  const cards = JSON.parse(original)
    .map(
      (c) =>
        '<div class="gig"><div class="gig_top">' +
        c.date +
        '<span class="img">' +
        c.badge.join('') +
        '</span></div><div class="gig_main"><div class="scroll nano"><div class="text nano-content">' +
        c.title +
        c.rooms.join('') +
        c.lineups.join('') +
        '</div></div></div><p class="footer">' +
        c.promoter +
        '</p></div>',
    )
    .join('');
  const envelope =
    '<!doctype html><html><body><div id="main"><div class="dates">' +
    cards +
    '</div></div><div id="footer"></div></body></html>';
  const malformed = envelope.replace('<div id="footer"></div>', '');
  const url = 'https://www.gretchen-club.de/';
  const adapter = "export {parse} from './legacy-baseline.cjs';";
  const requests = [{ url, accept: 'text/html', credentials: 'omit', redirect: 'manual' }];
  const ids = [
    '3622',
    '3614',
    '3524',
    '3547',
    '3623',
    '3503',
    '3573',
    '3643',
    '3651',
    '3635',
    '3599',
    '3627',
    '3630',
    '3546',
    '3494',
    '3620',
  ];
  const common = { requests, providerId: 'provider:gretchen', requestCount: 1 };
  function request(id, html, timing = {}) {
    const body = JSON.stringify({ url, body: html, ...timing });
    return {
      schemaVersion: 1,
      artifact: { language: 'javascript-module', code: adapter, sha256: digest(adapter) },
      fixtures: [{ id, body, sha256: digest(body) }],
    };
  }
  const good = request('saved-projection', envelope);
  assert.deepEqual(
    await runtime.executeLegacyBaselineDigest(good, Buffer.from('drift'), bundleHash),
    { status: 'rejected', code: 'baseline-bundle-pin-mismatch' },
  );
  assert.deepEqual(
    await runtime.executeLegacyBaselineDigest(good, Buffer.alloc(4 * 1024 * 1024 + 1), bundleHash),
    { status: 'rejected', code: 'baseline-bundle-size' },
  );
  async function check(input, expected) {
    const observed = await runtime.executeLegacyBaselineDigest(input, replayBytes, replayHash);
    assert.equal(observed.status, 'accepted', observed.code);
    const actualHash = observed.value.results[0].value.sha256;
    const expectedHash = digest(canonical(expected));
    assert.equal(actualHash, expectedHash);
    return {
      fixtureId: input.fixtures[0].id,
      fixtureHash: input.fixtures[0].sha256,
      actualHash,
      expectedHash,
    };
  }
  const goodExpected = {
    ...common,
    disposition: 'accepted',
    health: 'healthy',
    sourceStatus: 'success',
    scopeComplete: true,
    partitionComplete: [true],
    acceptedPartitions: 1,
    ids,
    diagnostics: [],
    captureHash: digest(envelope),
    evidenceHashes: [digest(envelope)],
  };
  const recordedCases = [];
  if (preflightMode) {
    console.log(
      JSON.stringify({
        replayDriver: 'gretchen-recorded-v1',
        baselineHash: digest(canonical(preflightBaseline)),
      }),
    );
  } else if (recorded) {
    for (const row of recorded.cases) {
      recordedCases.push(
        await check(
          request(row.id, row.html, {
            referenceTime: row.referenceTime,
            scope: row.scope,
            includeFacts: true,
          }),
          row.expected,
        ),
      );
    }
    const workerReceipt = await recordLegacyWorkerReplay(
      proposal,
      replayHash,
      recordedCases,
      recorded.suiteHash,
    );
    console.log(
      JSON.stringify(
        {
          workerReceipt,
          suiteHash: recorded.suiteHash,
          recordedCases,
          compiled: proposal.report.compiler,
          productionEligible: false,
        },
        null,
        2,
      ),
    );
  } else {
    const accepted = await check(good, goodExpected);
    const rejected = await check(request('missing-footer', malformed), {
      ...common,
      disposition: 'quarantined',
      health: 'degraded',
      sourceStatus: 'partial',
      scopeComplete: false,
      partitionComplete: [false],
      acceptedPartitions: 0,
      ids: [],
      diagnostics: [
        'failed',
        'transport-policy',
        'scope-unproven',
        'required-room-missing',
        'unexplained-empty',
        'programme-footer-cardinality',
      ],
      captureHash: digest(malformed),
      evidenceHashes: [],
    });
    if (proposal) {
      const wrongExpected = { ...goodExpected, ids: ids.slice(1) };
      await assert.rejects(check(good, wrongExpected), {
        code: 'ERR_ASSERTION',
        actual: accepted.actualHash,
        expected: digest(canonical(wrongExpected)),
      });
      assert.deepEqual(await runtime.executeLegacyBaselineDigest(good, replayBytes, bundleHash), {
        status: 'rejected',
        code: 'baseline-bundle-pin-mismatch',
      });
    }
    let savedResponse = null;
    if (savedCase) {
      const { bodyHash, bytes, caseHash, referenceTime, scope, expected, html } = savedCase;
      const result = await check(
        request('original-saved-response', html, { referenceTime, scope }),
        expected,
      );
      savedResponse = { bodyHash, bytes, caseHash, referenceTime, result };
    }
    const workerReceipt = proposal
      ? await qualifyLegacyWorkerReceipt(proposal, replayHash, [accepted, rejected])
      : null;
    console.log(
      JSON.stringify(
        {
          baseline,
          tree,
          lockHash,
          bundleHash,
          bundleBytes: bundle.byteLength,
          ...(savedResponse ? { savedResponse } : {}),
          ...(workerReceipt ? { syntheticWorkerReceipt: workerReceipt } : {}),
          ...(proposal
            ? {
                syntheticReplacement: {
                  ...proposal.report,
                  replayHash,
                  replayBytes: replayBytes.length,
                  rejectedOracleHash: digest(canonical({ ...goodExpected, ids: ids.slice(1) })),
                },
              }
            : {}),
          inventoryHash,
          savedProjectionHash: digest(original),
          runtimeImage: proof.imageId,
          probeHashes: proof.probeHashes,
          external,
          inventory,
          accepted,
          rejected,
          productionEligible: false,
        },
        null,
        2,
      ),
    );
  }
} finally {
  await rm(directory, { recursive: true, force: true });
}
