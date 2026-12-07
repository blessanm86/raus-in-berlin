const { spawnSync } = require('node:child_process');
const { mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

const profile = __dirname;
const { compilerOptions, contracts } = JSON.parse(readFileSync(join(profile, 'profile.json')));
const { format, parser } = JSON.parse(readFileSync(process.argv[2] ?? 'bundle.json'));
if (!Object.hasOwn(contracts, format) || typeof parser?.code !== 'string')
  throw Error('Expected a generated venue bundle with parser.code and a supported format');
const filenames = { 'javascript-module': 'candidate.mjs', 'typescript-module': 'candidate.mts' };
if (!Object.hasOwn(filenames, parser.language)) throw Error('Unsupported parser.language');
const filename = filenames[parser.language];

// Compile only: never import, emit or execute the submitted parser.
const stage = mkdtempSync(join(tmpdir(), 'venue-bundle-check-'));
try {
  writeFileSync(join(stage, filename), parser.code);
  writeFileSync(join(stage, 'contract.mts'), contracts[format]);
  writeFileSync(
    join(stage, 'tsconfig.json'),
    JSON.stringify({ compilerOptions, files: [filename, 'contract.mts'] }),
  );
  const result = spawnSync(
    join(profile, 'tsc'),
    ['--project', join(stage, 'tsconfig.json'), '--pretty', 'false'],
    {
      cwd: stage,
      env: { PATH: '/usr/bin:/bin', GOMAXPROCS: '1', GOMEMLIMIT: '128MiB' },
      stdio: 'inherit',
      timeout: 3500,
    },
  );
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 2;
  if (process.exitCode === 0) console.log('Strict compilation passed');
} finally {
  rmSync(stage, { recursive: true, force: true });
}
