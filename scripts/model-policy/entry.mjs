import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { digest, legacyReplayPaths } from './admission.mjs';
import { policyLimit, slug, validatePolicy, venuePolicyPath } from './layout.mjs';

function writeEntry(args) {
  assert(args.length === 1 && slug.test(args[0]), 'Usage: pnpm policy:entry <legacy-venue-dir>');
  const [dir] = args;
  let cwd = process.cwd();
  const git = (...args) =>
    execFileSync('git', ['--no-replace-objects', ...args], { cwd, encoding: 'utf8' });
  cwd = git('rev-parse', '--show-toplevel').trim();
  const base = git('merge-base', 'HEAD', 'origin/main').trim();
  const collector = 'apps/event-collector/';
  const venue = `${collector}src/venues/${dir}/`;
  const changed = new Set(
    (
      git('diff', '--name-only', '--no-renames', '-z', base, '--') +
      git('ls-files', '--others', '--exclude-standard', '-z')
    )
      .split('\0')
      .filter(Boolean)
      .sort(),
  );
  const file = (path) => {
    const stat = lstatSync(join(cwd, path), { throwIfNoEntry: false });
    return stat?.isFile() && !(stat.mode & 0o111);
  };
  const paths = legacyReplayPaths(dir);
  const fixture = [...changed].find(
    (path) =>
      path.startsWith(collector) && paths.fixture.test(path.slice(collector.length)) && file(path),
  );
  assert(fixture, `No same-PR replay fixture changed for ${dir}`);
  const suites = paths.tests.filter((path) => file(collector + path));
  const replayTest = suites.find((path) => changed.has(collector + path)) ?? suites[0];
  assert(
    replayTest,
    `No provider replay test found for ${dir} (expected ${paths.tests.join(' or ')})`,
  );
  const sources = [...changed].filter((path) => path.startsWith(venue));
  assert(sources.length && sources.length <= 16, `Expected 1–16 legacy source changes in ${venue}`);
  const replacements = sources.map((path) => {
    assert(
      /^[\w./-]+\.ts$/.test(path) &&
        !path.endsWith('.d.ts') &&
        file(path) &&
        git('ls-tree', base, '--', path).startsWith('100644 blob '),
      `Only existing regular venue TypeScript files may be replaced: ${path}`,
    );
    return { path, sourceHash: digest(readFileSync(join(cwd, path))) };
  });

  const path = venuePolicyPath(dir);
  const destination = join(cwd, path);
  for (const directory of ['scripts', 'scripts/model-policy', dirname(path)])
    assert(lstatSync(join(cwd, directory)).isDirectory(), 'Expected regular policy directories');
  const exists = lstatSync(destination, { throwIfNoEntry: false });
  assert(!exists || file(path), 'Expected a regular policy file');
  const original = exists ? readFileSync(destination, 'utf8') : '';
  const policy = original
    ? validatePolicy(JSON.parse(original))
    : { schemaVersion: 2, transitions: [] };
  const accepted = git('ls-tree', base, '--', path)
    ? validatePolicy(JSON.parse(git('show', `${base}:${path}`))).transitions
    : [];
  assert.deepEqual(
    policy.transitions.slice(0, accepted.length),
    accepted,
    'Accepted admission history cannot change',
  );
  const pending = policy.transitions
    .slice(accepted.length)
    .filter(
      (entry) =>
        entry?.origin === 'agent' &&
        entry.providerDirectories?.length === 1 &&
        entry.providerDirectories[0] === dir,
    );
  assert(pending.length <= 1, `Multiple pending agent entries for ${dir}`);
  const entry = pending[0] ?? { origin: 'agent', providerDirectories: [dir] };
  Object.assign(entry, {
    replacements,
    replayTest,
    replayFixture: fixture.slice(collector.length),
  });
  if (!pending.length) policy.transitions.push(entry);
  validatePolicy(policy);
  const updated = JSON.stringify(policy, null, 2) + '\n';
  assert(Buffer.byteLength(updated) <= policyLimit, 'Bounded policy metadata capacity exceeded');
  if (updated !== original) writeFileSync(destination, updated);
  console.log(`${path}: ${dir} → ${entry.replayTest} (${entry.replayFixture})`);
}

try {
  writeEntry(process.argv.slice(2));
} catch (error) {
  console.error(`Policy entry not written: ${error.message}`);
  process.exitCode = 1;
}
