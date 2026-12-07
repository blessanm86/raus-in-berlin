// Explicit synthetic in-flight parser cancellation; no paid upstream HTTP.
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { z } from 'zod';
import { createMaintenanceStore } from '../dist/maintenance/candidates.js';
import { IsolationConfigSchema } from '../dist/maintenance/isolation.js';
import { orchestrateGeneration } from '../dist/maintenance/orchestrate.js';
const [configFile, compilerDirectory, storeDirectory, priorReportFile, reportFile] =
  process.argv.slice(2);
if (!reportFile)
  throw new Error(
    'Provide config, compiler lib, shared store, prior orchestration report and new cancellation report',
  );
const isolation = IsolationConfigSchema.parse(JSON.parse(await readFile(configFile, 'utf8'))),
  store = createMaintenanceStore(storeDirectory),
  prior = JSON.parse(await readFile(priorReportFile, 'utf8')),
  original = await store.load(prior.results[0].report.requestHash, z.json());
const request = {
  ...original,
  runId: `run:simulation-inflight-${Date.now()}`,
  requestedAt: new Date(Date.now() - 1000).toISOString(),
  validUntil: new Date(Date.now() + 120000).toISOString(),
  maxElapsedMs: 90000,
};
const code =
  'declare function setInterval(callback:()=>void,milliseconds:number):unknown; export async function parse(input:{fixtureId:string;body:string}):Promise<unknown>{return await new Promise<unknown>(()=>{setInterval(()=>{},1000);});}';
const fakeBody = {
  id: 'gen-synthetic-cancellation',
  model: request.settings.model,
  provider: 'Anthropic',
  created: 1,
  object: 'chat.completion',
  system_fingerprint: null,
  choices: [
    {
      index: 0,
      finish_reason: 'stop',
      message: {
        role: 'assistant',
        content: JSON.stringify({ schemaVersion: 1, language: 'erasable-typescript-module', code }),
      },
    },
  ],
  usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30, cost: 0.25 },
};
const configDirectory = await mkdtemp(join(tmpdir(), 'ble131-probe-docker-')),
  execute = promisify(execFile),
  abort = new AbortController();
let calls = 0,
  containerName = null,
  observedRunning = false,
  cleanupConfirmed = false;
async function docker(args) {
  return execute(isolation.dockerBinary, ['--host', `unix://${isolation.socketPath}`, ...args], {
    env: { PATH: '/usr/bin:/bin', HOME: configDirectory, DOCKER_CONFIG: configDirectory },
    timeout: 2000,
    maxBuffer: 8192,
  });
}
try {
  const before = new Set(
    (await docker(['ps', '--filter', 'name=ble-parser-', '--format', '{{.Names}}'])).stdout
      .trim()
      .split('\n'),
  );
  const pending = orchestrateGeneration({
    store,
    request,
    apiKey: 'DUMMY-OFFLINE-KEY',
    ledgerDirectory: join(storeDirectory, 'cancellation-ledgers'),
    compilerDirectory,
    isolation,
    fetcher: async () => {
      calls++;
      return Response.json(fakeBody);
    },
    signal: abort.signal,
  });
  let complete = false;
  pending.finally(() => {
    complete = true;
  });
  const until = performance.now() + 30000;
  while (!complete && performance.now() < until) {
    const names = (
      await docker(['ps', '--filter', 'name=ble-parser-', '--format', '{{.Names}}'])
    ).stdout
      .trim()
      .split('\n')
      .filter((name) => /^ble-parser-[a-f0-9-]{36}$/.test(name) && !before.has(name));
    for (const name of names) {
      let inspected;
      try {
        inspected = (
          await docker(['inspect', '--format', '{{.State.Running}} {{json .Config.Cmd}}', name])
        ).stdout;
      } catch {
        continue;
      }
      if (inspected.startsWith('true ') && inspected.includes('/input/runner.mjs')) {
        containerName = name;
        observedRunning = true;
        abort.abort();
        break;
      }
    }
    if (observedRunning) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (!observedRunning) abort.abort();
  const outcome = await pending;
  if (containerName) {
    try {
      await docker(['inspect', containerName]);
    } catch (error) {
      cleanupConfirmed = error.code === 1 && error.stderr.includes('No such object');
    }
    const alive = (
      await docker(['ps', '--filter', `name=${containerName}`, '--format', '{{.Names}}'])
    ).stdout.trim();
    cleanupConfirmed &&= alive === '';
  }
  const passed =
    observedRunning &&
    cleanupConfirmed &&
    calls === 1 &&
    outcome.report.status === 'cancelled' &&
    outcome.report.automaticPromotion === false;
  await writeFile(
    reportFile,
    JSON.stringify(
      {
        schemaVersion: 1,
        kind: 'SYNTHETIC-INFLIGHT-CANCELLATION-NO-PAID-CALL',
        containerName,
        observedRunning,
        cleanupConfirmed,
        calls,
        ...outcome,
        passed,
      },
      null,
      2,
    ) + '\n',
    { flag: 'wx', mode: 0o400 },
  );
  console.log(
    JSON.stringify({
      reportFile,
      containerName,
      observedRunning,
      cleanupConfirmed,
      calls,
      status: outcome.report.status,
      passed,
    }),
  );
  process.exitCode = passed ? 0 : 2;
} finally {
  abort.abort();
  await rm(configDirectory, { recursive: true, force: true });
}
