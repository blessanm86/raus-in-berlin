import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { access, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { base, build, digest, verify } from './bundle.mjs';

const [root, a, b, out] = process.argv.slice(2).map((v) => resolve(v));
const raw = await readFile(join(a, 'receipt.json'));
const receipt = JSON.parse(raw);
const trusted = digest(raw);
const clean = await verify(root, a, trusted);
assert.deepEqual(clean, await verify(root, b, trusted));
assert.deepEqual(raw, await readFile(join(b, 'receipt.json')));
console.log(
  JSON.stringify({ case: 'clean-independent-checkout', accepted: true, hash: digest(clean) }),
);
const changed = Buffer.from(clean);
changed[changed.length - 2] ^= 1;
await mkdir(out);
for (const [name, bytes, metadata, expected, pattern] of [
  ['same-length-bundle-bit-flip', changed, raw, trusted, /Bundle bytes do not match/],
  [
    'bundle-and-self-consistent-receipt',
    changed,
    JSON.stringify({ ...receipt, bundleHash: digest(changed) }),
    trusted,
    /Untrusted receipt/,
  ],
  [
    'stale-revision-with-matching-anchor',
    clean,
    JSON.stringify({ ...receipt, revision: base }),
    null,
    /Stale bundle revision/,
  ],
]) {
  const location = join(out, name);
  await mkdir(location);
  await writeFile(join(location, 'venue.cjs'), bytes);
  await writeFile(join(location, 'receipt.json'), metadata);
  await assert.rejects(verify(root, location, expected ?? digest(metadata)), pattern);
  console.log(JSON.stringify({ case: name, rejected: true, reason: pattern.source }));
}

// Test a modified shared input in the disposable test checkout only. An observable
// mistake would be rebuilding and promoting an artifact from a dirty working copy.
const path = 'apps/event-collector/src/parsing/notices.ts';
assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' }), '');
const source = join(root, path);
const original = await readFile(source);
assert.equal(receipt.inputs[path], digest(original));
const candidate = join(out, 'dirty-build');
try {
  await writeFile(
    source,
    Buffer.concat([original, Buffer.from('\n// BLE-639 controlled dirty input\n')]),
  );
  await assert.rejects(build(root, candidate), /Dirty source checkout/);
  await assert.rejects(access(candidate), { code: 'ENOENT' });
  console.log(
    JSON.stringify({ case: 'dirty-shared-source', rejected: true, artifactEmitted: false }),
  );
} finally {
  await writeFile(source, original);
}
assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' }), '');

const coverage = async (dir) => {
  const files = await readdir(dir);
  assert(files.length && files.every((file) => file.endsWith('.json')));
  const scripts = [];
  for (const file of files) {
    const { result } = JSON.parse(await readFile(join(dir, file)));
    scripts.push(
      ...result
        .filter(({ functions }) => functions.some((f) => f.ranges.some((r) => r.count > 0)))
        .map(({ url }) => url),
    );
  }
  assert(scripts.length);
  return [...new Set(scripts)].sort();
};
const columbia = (scripts) =>
  scripts
    .flatMap((url) => {
      const result = /\/venues\/columbia-theater\/([^/?]+)/.exec(url);
      return result ? [result[1]] : [];
    })
    .sort();
const runRoot = resolve(out, '..');
const buildScripts = await coverage(join(runRoot, 'coverage-build'));
assert.deepEqual(columbia(buildScripts), []);
const direct = columbia(await coverage(join(runRoot, 'coverage-direct')));
assert(
  direct.includes('adapter.js') && direct.includes('normalize.js'),
  'Direct control must detect host execution',
);
const guestScripts = await coverage(join(runRoot, 'coverage-guest'));
assert(![...buildScripts, ...guestScripts].some((url) => /\/venue\.cjs(?:\?|$)/.test(url)));
const guest = columbia(guestScripts);
assert.deepEqual(guest, ['definition.js']);
console.log(
  JSON.stringify({
    case: 'host-coverage',
    build: columbia(buildScripts),
    direct,
    guest,
    hostGuestBundleEvaluated: false,
  }),
);
