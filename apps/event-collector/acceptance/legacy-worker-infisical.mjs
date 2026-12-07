import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const check = args.length === 1 && args[0] === '--check';
const bounded = args[0] === '--failure-repair';
if (
  !check &&
  (args.length !== (bounded ? 6 : 4) || !/^[a-f0-9]{64}$/.test(args[bounded ? 1 : 2]))
) {
  console.error(
    'Usage: legacy-worker-infisical.mjs --check | BASELINE_CHECKOUT APPROVAL_JSON APPROVAL_SHA256 BASELINE_JSON | --failure-repair APPROVAL_SHA256 BASELINE_CHECKOUT BASELINE_JSON RUNTIME_JSON COMPILER_DIR',
  );
  process.exit(2);
}

const root = fileURLToPath(new URL('../../../', import.meta.url));
const devProjectId = 'f10164ab-a404-4525-9541-1bf04d20c3b0';
const devSecretName = 'OPENROUTER_VENUE_REPAIR_API_KEY';
const {
  INFISICAL_CLIENT_ID: clientId,
  INFISICAL_CLIENT_SECRET: clientSecret,
  INFISICAL_TOKEN: token,
} = process.env;
const machineAuth = token !== undefined || clientId !== undefined || clientSecret !== undefined;

async function infisicalJson(path, options) {
  const response = await fetch(`https://app.infisical.com${path}`, {
    ...options,
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error('Infisical request failed');
  return response.json();
}

let secret;
try {
  if (machineAuth) {
    let accessToken = token;
    if (accessToken === undefined && clientId && clientSecret) {
      ({ accessToken } = await infisicalJson('/api/v1/auth/universal-auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clientId, clientSecret }),
      }));
    }
    if (!accessToken) throw new Error('Missing Infisical machine credentials');
    // Machine credentials are for this dev target only. Never follow imports or references.
    const query = new URLSearchParams({
      projectId: devProjectId,
      environment: 'dev',
      secretPath: '/',
      type: 'shared',
      expandSecretReferences: 'false',
      includeImports: 'false',
    });
    const result = await infisicalJson(`/api/v4/secrets/${devSecretName}?${query}`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!result.secret?.secretValueHidden) secret = result.secret?.secretValue;
  } else {
    const cliEnvironment = { ...process.env, INFISICAL_DISABLE_TELEMETRY: '1' };
    delete cliEnvironment.OPENROUTER_API_KEY;
    secret = execFileSync(
      'infisical',
      [
        'secrets',
        'get',
        '--plain',
        '--silent',
        '--expand=false',
        '--include-imports=false',
        '--secret-overriding=false',
        '--log-destination=stderr',
        '--profile',
        process.env.INFISICAL_PROFILE || 'raus-in-berlin',
        '--projectId',
        process.env.INFISICAL_PROJECT_ID || devProjectId,
        '--env',
        process.env.INFISICAL_ENV || 'dev',
        '--path',
        process.env.INFISICAL_SECRET_PATH || '/',
        '--',
        process.env.INFISICAL_SECRET_NAME || devSecretName,
      ],
      {
        cwd: root,
        env: cliEnvironment,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 30000,
        maxBuffer: 8192,
      },
    );
  }
  secret = secret?.trim();
  if (!secret || /\s/.test(secret)) throw new Error('Expected one non-empty secret value');
} catch (error) {
  // Never print provider errors or captured streams; they can contain credentials.
  console.error(
    machineAuth
      ? 'Could not load OPENROUTER_API_KEY. Check Infisical machine credentials and read access to the Dev project.'
      : error.code === 'ENOENT'
        ? 'Install the Infisical CLI and make it available on PATH.'
        : 'Could not load OPENROUTER_API_KEY. Check the Infisical login, project, environment and secret path.',
  );
  process.exit(1);
}

if (check) {
  console.log('Infisical supplied OPENROUTER_API_KEY. No OpenRouter request was made.');
} else {
  const allowed = ['HOME', 'LANG', 'LC_ALL', 'PATH', 'TMPDIR', 'TZ'];
  const workerEnvironment = Object.fromEntries(
    allowed
      .filter((name) => process.env[name] !== undefined)
      .map((name) => [name, process.env[name]]),
  );
  const script = bounded ? './bounded-repair.mjs' : './legacy-worker-dispatch.mjs';
  const workerArgs = bounded ? ['dispatch', ...args.slice(1), '--execute-paid'] : args;
  const result = spawnSync(
    process.execPath,
    [fileURLToPath(new URL(script, import.meta.url)), ...workerArgs],
    {
      env: { ...workerEnvironment, OPENROUTER_API_KEY: secret },
      stdio: 'inherit',
    },
  );
  if (result.error) console.error('Could not start the legacy repair dispatcher.');
  process.exitCode = result.status ?? 1;
}
