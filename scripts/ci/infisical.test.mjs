import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

function read(data, required, optional = '') {
  const cwd = mkdtempSync(join(tmpdir(), 'infisical-test-'));
  const input = join(cwd, 'values');
  const output = join(cwd, 'output');
  try {
    writeFileSync(input, data);
    const result = spawnSync(
      process.execPath,
      [fileURLToPath(new URL('../../.github/actions/read-infisical/read.mjs', import.meta.url))],
      {
        cwd,
        env: {
          GITHUB_WORKSPACE: cwd,
          VALUES_PATH: '/values',
          REQUIRED_KEYS: required,
          OPTIONAL_KEYS: optional,
          GITHUB_OUTPUT: output,
        },
        encoding: 'utf8',
      },
    );
    assert.ifError(result.error);
    assert.equal(existsSync(input), false, 'the exported file must not survive');
    assert.equal(existsSync(join(cwd, 'ran-shell')), false, 'the export is data, not shell code');
    return { ...result, output: existsSync(output) ? readFileSync(output, 'utf8') : '' };
  } finally {
    rmSync(cwd, { recursive: true });
  }
}

test('pull-request workflows cannot reach production credentials', () => {
  const workflows = new URL('../../.github/workflows/', import.meta.url);
  const productionAccess =
    /read-infisical|Infisical\/secrets-action|id-token:\s+write|\bsecrets\s*[.[]|^\s+secrets:|uses:\s*\.\/\.github\/workflows\//m;
  const mainPushOrDispatch =
    /\n    if: >-\n      !cancelled\(\) && github\.ref == 'refs\/heads\/main' && \(github\.event_name == 'push' \|\| github\.event_name == 'workflow_dispatch'\) &&\n/;
  for (const file of readdirSync(workflows).filter((name) => /\.ya?ml$/.test(name))) {
    const yaml = readFileSync(new URL(file, workflows), 'utf8');
    const triggers = yaml.match(/^on:([^\n]*(?:\n[ \t][^\n]*)*)/m)?.[1] || '';
    if (!/\bpull_request(?:_target)?\b/.test(triggers)) continue;
    const [header, jobs] = yaml.split(/^jobs:\s*$/m);
    assert.doesNotMatch(header, productionAccess, file);
    const sections = jobs.split(/^  ([\w-]+):[ \t]*$/m);
    for (let i = 1; i < sections.length; i += 2) {
      const [name, job] = sections.slice(i, i + 2);
      if (productionAccess.test(job)) assert.match(job, mainPushOrDispatch, `${file}: ${name}`);
    }
  }
});

test('workflow expressions do not parse an empty Infisical output from a skipped read', () => {
  const workflows = new URL('../../.github/workflows/', import.meta.url);
  for (const file of readdirSync(workflows).filter((name) => /\.ya?ml$/.test(name))) {
    const yaml = readFileSync(new URL(file, workflows), 'utf8');
    assert.doesNotMatch(yaml, /fromJSON\(\s*steps\.[\w-]+\.outputs\.values\s*\)/i, file);
  }
});

test('only requested keys become masked step outputs, without executing their contents', () => {
  const literal = "a'$(touch ran-shell)%0A";
  const result = read(`TOKEN='${literal}'\nEXTRA='not-requested'`, 'TOKEN', 'OPTIONAL_TOKEN');
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.output.slice('values='.length)), { TOKEN: literal });
  assert.match(result.stdout, /::add-mask::a'\$\(touch ran-shell\)%250A/);
  assert.doesNotMatch(result.stdout + result.output, /not-requested/);
});

test('missing or empty required values fail; absent optional values do not become enabled', () => {
  for (const data of ['', "TOKEN='  '"]) {
    const missing = read(data, 'TOKEN');
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /Required Infisical value TOKEN is missing or empty/);
    assert.equal(missing.output, '');
  }
  const optional = read('', '', 'COLLECTOR_STORAGE_RETENTION_ENABLED');
  assert.equal(optional.status, 0, optional.stderr);
  assert.equal(optional.output, 'values={}\n');
});

test('the retention switch requires exact true and does not mask boolean job outputs', () => {
  for (const raw of ['true', 'TRUE']) {
    const result = read(
      `COLLECTOR_STORAGE_RETENTION_ENABLED='${raw}'\nTOKEN='dummy-token'`,
      'TOKEN',
      'COLLECTOR_STORAGE_RETENTION_ENABLED',
    );
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.output.slice('values='.length)), {
      COLLECTOR_STORAGE_RETENTION_ENABLED: raw === 'true' ? 'true' : 'false',
      TOKEN: 'dummy-token',
    });
    assert.doesNotMatch(result.stdout, /^::add-mask::(?:true|false)$/m);
    assert.match(result.stdout, /^::add-mask::dummy-token$/m);
  }
});

test('Dash0 asset apply fails rather than reporting success without a management token', () => {
  const script = fileURLToPath(new URL('../../ops/dash0/apply.sh', import.meta.url));
  const result = spawnSync('bash', [script, '--apply'], {
    env: { PATH: process.env.PATH },
    encoding: 'utf8',
  });
  assert.ifError(result.error);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /Set DASH0_AUTH_TOKEN from the Dash0 management token/);
});
