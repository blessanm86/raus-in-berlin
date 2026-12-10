import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import {
  FullCompileSnapshotSchema,
  stageFullCompileSnapshot,
  type FullCompileSnapshot,
} from './legacy-compile-snapshot.js';
import { COMPILER_FILES, COMPILER_VERSION, TRANSITION_CONTRACT_SHA256 } from './compiler-pin.js';
import {
  TRANSITION_COMPILE_CHECK,
  STRICT_ARTIFACT_COMPILER_OPTIONS,
} from './transition-declarations.js';
import { venueParsingHelpers } from '../parsing/venue-helpers.js';
import { stageVenueParsing } from './venue-parsing-stage.js';
import { stageVenueEngine } from './venue-engine.js';
import {
  MAX_VENUE_GRAPH_BYTES,
  MAX_VENUE_GRAPH_REQUESTS,
  MAX_VENUE_RESPONSE_BYTES,
  venueResponseLimit,
} from './venue-response-limit.js';
import {
  LEGACY_HTML_PACKAGE_CAP,
  LEGACY_PACKAGE_SPECIFIERS,
  legacyPackageBytes,
  legacyPackageDeclarations,
  stageLegacyPackage,
  type LegacyPackageLocations,
  type LegacyPackageSpecifier,
} from './legacy-package.js';
const sha = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
export const ISOLATION_VERSION = 'docker-parser-isolation-v1';
export const ISOLATION_IMAGE =
  'docker.io/library/node@sha256:91acba91b842bec0bf7ea6f5e09c644c7ccad72c4996ed9616d861d1c7cd60d4';
// The full official Node image includes the ps command used by the unchanged Crawlee scheduler.
const LEGACY_BASELINE_IMAGE =
  'docker.io/library/node@sha256:0e84a1a8a11b9a42374419513e0825262dfd6f072eeb4a724c52fc0aab3061d2';
export const HOSTED_LEGACY_REPLAY_IMAGE =
  'docker.io/library/node@sha256:0d41de3612a3aab1befe508106436a86bb0231232050406ff9e850f1bf489ad0';
export const ISOLATION_LIMITS = Object.freeze({
  memoryBytes: 256 * 1024 * 1024,
  pids: 32,
  cpus: 1,
  cpuSeconds: 2,
  wallMs: 5000,
  outputBytes: 65536,
  stderrBytes: 16384,
  fileBytes: 65536,
  tmpfsBytes: 1048576,
  artifactBytes: 65536,
  fixtureBytes: MAX_VENUE_RESPONSE_BYTES,
  totalFixtureBytes: 8 * 1024 * 1024,
  fixtures: 8,
});
export const IsolationConfigSchema = z.strictObject({
  schemaVersion: z.literal(1),
  dockerBinary: z.enum([
    '/usr/local/bin/docker',
    '/Applications/Docker.app/Contents/Resources/bin/docker',
  ]),
  socketPath: z.string().startsWith('/'),
  image: z.literal(ISOLATION_IMAGE),
  nodeVersion: z.literal('24.22.0'),
  architecture: z.literal('arm64'),
});
export type IsolationConfig = z.infer<typeof IsolationConfigSchema>;
export const LEGACY_SAVED_GRAPH_CAPTURE_BYTES = 1024 * 1024;
const LEGACY_SAVED_GRAPH_TMPFS_BYTES = 2 * 1024 * 1024;
// The x64 tarball is integrity-pinned in pnpm-lock.yaml. Its declarations
// have the same bytes as the ARM64 package; only the native executable differs.
const X64_COMPILER_FILES = COMPILER_FILES.map((file) =>
  file.name === 'tsc'
    ? {
        name: 'tsc',
        bytes: 24101026,
        sha256: '4f2de678286401759b3fb4475bafe35b8f32b4b3a07d92642bbf37eadc9b34a4',
      }
    : file,
);
type RuntimeConfig = {
  savedGraph?: true;
  nativeControl?: { fileBytes: number; tmpfsBytes: number };
} & Omit<IsolationConfig, 'image' | 'architecture' | 'dockerBinary'> & {
    image:
      typeof ISOLATION_IMAGE | typeof LEGACY_BASELINE_IMAGE | typeof HOSTED_LEGACY_REPLAY_IMAGE;
    architecture: 'arm64' | 'amd64';
    dockerBinary: IsolationConfig['dockerBinary'] | '/usr/bin/docker';
  };
const FixtureSchema = z.strictObject({
  id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/),
  body: z.string(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
});
export const ParserRequestSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    artifact: z.strictObject({
      language: z.enum(['javascript-module', 'erasable-typescript-module']),
      code: z.string().min(1),
      sha256: z.string().regex(/^[a-f0-9]{64}$/),
    }),
    fixtures: z.array(FixtureSchema).min(1).max(ISOLATION_LIMITS.fixtures),
  })
  .superRefine((request, ctx) => {
    const fail = (message: string) => ctx.addIssue({ code: 'custom', message });
    if (
      sha(request.artifact.code) !== request.artifact.sha256 ||
      Buffer.byteLength(request.artifact.code) > ISOLATION_LIMITS.artifactBytes
    )
      fail('Artifact hash/size invalid');
    if (new Set(request.fixtures.map((f) => f.id)).size !== request.fixtures.length)
      fail('Duplicate fixture identity');
    let total = 0;
    for (const fixture of request.fixtures) {
      total += Buffer.byteLength(fixture.body);
      if (
        sha(fixture.body) !== fixture.sha256 ||
        Buffer.byteLength(fixture.body) > ISOLATION_LIMITS.fixtureBytes
      )
        fail('Fixture hash/size invalid');
    }
    if (total > ISOLATION_LIMITS.totalFixtureBytes) fail('Total fixture byte cap exceeded');
  });
export type ParserRequest = z.infer<typeof ParserRequestSchema>;
/** Separate bounds for serialized full graphs. */
export const GRAPH_ISOLATION_LIMITS = Object.freeze({
  fixtureBytes: 8388608,
  artifactBytes: 131072,
  resultBytes: 8388608,
});
export const GraphRequestSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    artifact: ParserRequestSchema.shape.artifact,
    fixtures: z.array(FixtureSchema).length(1),
  })
  .superRefine((request, ctx) => {
    const fail = (message: string) => ctx.addIssue({ code: 'custom', message });
    if (
      sha(request.artifact.code) !== request.artifact.sha256 ||
      Buffer.byteLength(request.artifact.code) > GRAPH_ISOLATION_LIMITS.artifactBytes
    )
      fail('Graph artifact hash/size invalid');
    for (const fixture of request.fixtures)
      if (
        sha(fixture.body) !== fixture.sha256 ||
        Buffer.byteLength(fixture.body) > GRAPH_ISOLATION_LIMITS.fixtureBytes
      )
        fail('Graph fixture hash/size invalid');
  });
export type GraphRequest = z.infer<typeof GraphRequestSchema>;
type GraphPages = {
  sourceId: string;
  hashes: readonly string[];
  read: (hash: string) => Promise<Buffer>;
};
// This staging limit is for a host-pinned, unchanged baseline bundle.
export const LEGACY_BASELINE_CAPTURE_BYTES = 256 * 1024;

const BASELINE_BUNDLE_LIMIT = 4 * 1024 * 1024;
const BASELINE_ARTIFACT = 'legacy-baseline.cjs';
const LegacyModuleSchema = z.strictObject({
  path: z
    .string()
    .max(256)
    .regex(/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*(?:\/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*)*\.js$/),
  code: z.string(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
});
function validateLegacyModules(
  modules: readonly z.infer<typeof LegacyModuleSchema>[],
  ctx: z.RefinementCtx,
  additionalBytes = 0,
) {
  const paths = new Set<string>();
  let bytes = additionalBytes;
  for (const module of modules) {
    const path = module.path.toLowerCase();
    const size = Buffer.byteLength(module.code);
    bytes += size;
    if (
      path.split('/').includes('node_modules') ||
      paths.has(path) ||
      sha(module.code) !== module.sha256 ||
      size > ISOLATION_LIMITS.fileBytes
    ) {
      ctx.addIssue({ code: 'custom', message: 'Legacy module path, hash or size is invalid' });
    }
    paths.add(path);
  }
  if (bytes > GRAPH_ISOLATION_LIMITS.artifactBytes) {
    ctx.addIssue({ code: 'custom', message: 'Legacy module graph exceeds its byte cap' });
  }
}
const legacyPackage = z.enum(LEGACY_PACKAGE_SPECIFIERS).optional();
function packageBytesAgainstSourceCap(
  specifier: LegacyPackageSpecifier | undefined,
  stage: 'compile' | 'runtime',
  ctx: z.RefinementCtx,
  includeDecodeDeclarations = false,
) {
  if (!specifier) return 0;
  const bytes = legacyPackageBytes(specifier, stage, includeDecodeDeclarations);
  if (specifier === 'entities/lib/decode.js') return bytes;
  if (bytes > LEGACY_HTML_PACKAGE_CAP)
    ctx.addIssue({ code: 'custom', message: 'Pinned HTML dependency graph exceeds its byte cap' });
  return 0;
}
export const LegacyGraphRequestSchema = GraphRequestSchema.safeExtend({
  modules: z.array(LegacyModuleSchema).min(1).max(144),
  packageSpecifier: legacyPackage,
}).superRefine((request, ctx) =>
  validateLegacyModules(
    request.modules,
    ctx,
    Buffer.byteLength(request.artifact.code) +
      packageBytesAgainstSourceCap(request.packageSpecifier, 'runtime', ctx),
  ),
);

type LegacyGraphRequest = z.infer<typeof LegacyGraphRequestSchema>;
const legacySourcePath = z
  .string()
  .max(256)
  .regex(/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*(?:\/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*)*\.ts$/);
export const LegacyCompileRequestSchema = z
  .strictObject({
    entry: legacySourcePath,
    includeDecodeDeclarations: z.boolean().optional(),
    adapterExport: z
      .string()
      .regex(/^[a-zA-Z_$][a-zA-Z0-9_$]{0,63}$/)
      .optional(),
    packageSpecifier: legacyPackage,
    modules: z
      .array(LegacyModuleSchema.extend({ path: legacySourcePath }))
      .min(1)
      .max(208),
  })
  .superRefine((request, ctx) => {
    const includeDecodeDeclarations =
      request.packageSpecifier === 'entities/lib/decode.js' ||
      request.includeDecodeDeclarations === true;
    validateLegacyModules(
      request.modules,
      ctx,
      packageBytesAgainstSourceCap(
        request.packageSpecifier,
        'compile',
        ctx,
        includeDecodeDeclarations,
      ),
    );
    if (
      request.entry.endsWith('.d.ts') ||
      !request.modules.some((module) => module.path === request.entry)
    ) {
      ctx.addIssue({
        code: 'custom',
        message: 'Legacy compile entry must be staged TypeScript source',
      });
    }
  });

const GraphDigestSchema = z.strictObject({
  schemaVersion: z.literal(1),
  results: z
    .array(
      z.strictObject({
        fixtureId: FixtureSchema.shape.id,
        value: z.strictObject({
          sha256: z.string().regex(/^[a-f0-9]{64}$/),
          bytes: z.number().int().nonnegative().max(GRAPH_ISOLATION_LIMITS.resultBytes),
        }),
      }),
    )
    .length(1),
});

export interface ProbeResult {
  id: string;
  code: number | null;
  signal: string | null;
  timedOut: boolean;
  outputExceeded: boolean;
  cleanupConfirmed: boolean;
  programHash: string;
  stdoutHash: string;
}
export type IsolationStatus =
  | {
      verified: false;
      code:
        | 'runtime-unconfigured'
        | 'socket-unavailable'
        | 'foreign-socket'
        | 'daemon-unavailable'
        | 'image-unavailable'
        | 'capability-failed';
      version: typeof ISOLATION_VERSION;
      failedProbe?: { name: string; exitCode: number | null };
    }
  | {
      verified: true;
      code: 'verified';
      version: typeof ISOLATION_VERSION;
      imageId: string;
      image: string;
      architecture: RuntimeConfig['architecture'];
      serverVersion: string;
      probeHashes: string[];
      probes: ProbeResult[];
    };
export interface CommandResult {
  code: number | null;
  signal: string | null;
  stdout: Buffer;
  stderr: Buffer;
  timedOut: boolean;
  outputExceeded: boolean;
  cancelled: boolean;
}
/** Resource/process failures never qualify as a clean full-graph layout rejection. */
export function graphProcessFailureCode(
  result: Pick<CommandResult, 'code' | 'signal' | 'timedOut' | 'outputExceeded' | 'cancelled'>,
): string | null {
  if (result.cancelled) return 'cancelled';
  if (result.outputExceeded) return 'output-cap';
  if (result.timedOut) return 'wall-time-cap';
  if (result.signal !== null || (result.code !== 0 && result.code !== 1))
    return 'candidate-process-failed';
  return result.code === 1 ? 'candidate-failed' : null;
}
/** Host-owned command runner; no shell, ambient credentials, Docker context or endpoint overrides. */
async function command(
  binary: string,
  args: string[],
  configDirectory: string,
  timeoutMs: number,
  outputBytes = ISOLATION_LIMITS.outputBytes,
  abortSignal?: AbortSignal,
): Promise<CommandResult> {
  if (abortSignal?.aborted)
    return {
      code: null,
      signal: null,
      stdout: Buffer.alloc(0),
      stderr: Buffer.alloc(0),
      timedOut: false,
      outputExceeded: false,
      cancelled: true,
    };
  return new Promise((resolveCommand) => {
    const child = spawn(binary, args, {
      env: { PATH: '/usr/bin:/bin', DOCKER_CONFIG: configDirectory, HOME: configDirectory },
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    });
    const stdout: Buffer[] = [],
      stderr: Buffer[] = [];
    let out = 0,
      err = 0,
      timedOut = false,
      outputExceeded = false,
      settled = false,
      cancelled = false;
    const kill = () => {
      if (child.pid)
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch {
          /* process already exited */
        }
    };
    const cancel = () => {
      cancelled = true;
      kill();
    };
    abortSignal?.addEventListener('abort', cancel, { once: true });
    if (abortSignal?.aborted) cancel();
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, timeoutMs);
    child.stdout.on('data', (value: Buffer) => {
      out += value.length;
      if (out <= outputBytes) stdout.push(value);
      else {
        outputExceeded = true;
        kill();
      }
    });
    child.stderr.on('data', (value: Buffer) => {
      err += value.length;
      if (err <= ISOLATION_LIMITS.stderrBytes) stderr.push(value);
      else {
        outputExceeded = true;
        kill();
      }
    });
    const finish = (code: number | null, signal: string | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      abortSignal?.removeEventListener('abort', cancel);
      resolveCommand({
        code,
        signal,
        stdout: Buffer.concat(stdout),
        stderr: Buffer.concat(stderr),
        timedOut,
        outputExceeded,
        cancelled,
      });
    };
    child.on('error', () => finish(null, 'spawn-error'));
    child.on('close', finish);
  });
}
async function removeStage(directory: string): Promise<void> {
  // Readonly bind inputs must be made host-writable again before directory removal.
  await chmod(directory, 0o700);
  for (const child of await readdir(directory, { withFileTypes: true })) {
    if (child.isDirectory()) await removeStage(join(directory, child.name));
  }
  await rm(directory, { recursive: true, force: true });
}
function fileLimit(config: RuntimeConfig): number {
  if (config.savedGraph) return LEGACY_SAVED_GRAPH_CAPTURE_BYTES;
  return config.image === LEGACY_BASELINE_IMAGE
    ? LEGACY_BASELINE_CAPTURE_BYTES
    : ISOLATION_LIMITS.fileBytes;
}

function tmpfsLimit(config: RuntimeConfig): number {
  return config.savedGraph ? LEGACY_SAVED_GRAPH_TMPFS_BYTES : ISOLATION_LIMITS.tmpfsBytes;
}

function jobLimits(config: RuntimeConfig, entry: string) {
  return entry === 'graph-digest-runner.mjs' && config.nativeControl
    ? config.nativeControl
    : { fileBytes: fileLimit(config), tmpfsBytes: tmpfsLimit(config) };
}

export function dockerCreateArguments(
  config: RuntimeConfig,
  name: string,
  inputDirectory: string,
  entry = 'runner.mjs',
): string[] {
  if (
    !/^ble-parser-[a-f0-9-]{36}$/.test(name) ||
    /[,=\r\n]/.test(inputDirectory) ||
    !['runner.mjs', 'probe.mjs', 'compile.mjs', 'graph-digest-runner.mjs'].includes(entry)
  )
    throw new Error('Invalid host-owned container parameters');
  const limits = jobLimits(config, entry);
  return [
    '--host',
    `unix://${config.socketPath}`,
    'create',
    '--name',
    name,
    '--pull=never',
    `--platform=linux/${config.architecture}`,
    '--network=none',
    '--read-only',
    '--user=65534:65534',
    '--cap-drop=ALL',
    '--security-opt=no-new-privileges=true',
    '--init',
    '--log-driver=none',
    '--ipc=private',
    '--shm-size=1m',
    `--memory=${ISOLATION_LIMITS.memoryBytes}`,
    `--memory-swap=${ISOLATION_LIMITS.memoryBytes}`,
    '--cpus=1',
    `--pids-limit=${ISOLATION_LIMITS.pids}`,
    `--ulimit=cpu=${ISOLATION_LIMITS.cpuSeconds}:${ISOLATION_LIMITS.cpuSeconds}`,
    `--ulimit=fsize=${limits.fileBytes}:${limits.fileBytes}`,
    '--ulimit=nofile=64:64',
    '--ulimit=core=0:0',
    '--tmpfs',
    `/output:rw,noexec,nosuid,nodev,size=${limits.tmpfsBytes},uid=65534,gid=65534,mode=0700`,
    '--mount',
    `type=bind,source=${inputDirectory},target=/input,readonly`,
    '--workdir=/input',
    '--env=HOME=/nonexistent',
    '--env=TMPDIR=/output',
    '--env=NODE_ENV=production',
    '--entrypoint=/usr/local/bin/node',
    config.image,
    '--no-addons',
    '--disable-proto=throw',
    '--max-old-space-size=64',
    `/input/${entry}`,
  ];
}
/** Private runner is copied as data; only the isolated Node process imports the candidate. */
const RUNNER = String.raw`
import { readFile } from 'node:fs/promises';
const request = JSON.parse(await readFile('/input/request.json', 'utf8'));
const candidate = await import('/input/' + request.artifactFile);
if (typeof candidate.parse !== 'function') throw new Error('parse export required');
const results = [];
for (const fixture of request.fixtures) {
  const body = await readFile('/input/' + fixture.file, 'utf8');
  results.push({ fixtureId: fixture.id, value: await candidate.parse(Object.freeze({ fixtureId: fixture.id, body })) });
}
process.stdout.write(JSON.stringify({ schemaVersion: 1, results }));
`;
/** Host-authored runner emits a digest, never graph results or host-side expected answers. */
export const GRAPH_DIGEST_RUNNER = String.raw`
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
const hash=text=>createHash('sha256').update(text).digest('hex');
const canonical=value=>{if(value===null||typeof value!=='object')return JSON.stringify(value);if(Array.isArray(value))return '['+value.map(canonical).join(',')+']';return '{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical(value[key])).join(',')+'}';};
const request=JSON.parse(await readFile('/input/request.json','utf8'));
const candidate=await import('/input/'+request.artifactFile);
if(typeof candidate.parse!=='function')throw new Error('parse export required');
const results=[];
for(const fixture of request.fixtures){
 const body=await readFile('/input/'+fixture.file,'utf8');
 const readPage=fixture.pageCount===undefined?undefined:async index=>{
  if(!Number.isSafeInteger(index)||index<0||index>=fixture.pageCount)throw new Error('invalid graph page index');
  return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(await readFile('/input/pages/'+index));
 };
 const value=await candidate.parse(Object.freeze({fixtureId:fixture.id,body,hash,...(readPage?{readPage}:{})}));
 const encoded=canonical(value);
 if(typeof encoded!=='string'||Buffer.byteLength(encoded)>8388608)throw new Error('graph result cap');
 results.push({fixtureId:fixture.id,value:{sha256:hash(encoded),bytes:Buffer.byteLength(encoded)}});
}
process.stdout.write(JSON.stringify({schemaVersion:1,results}));
`;
const CAPABILITY_PROBE = String.raw`
import { readFile, writeFile } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import net from 'node:net';
let readDenied=false, writeDenied=false, hostDenied=false, networkDenied=false;
try { await writeFile('/input/fixture.txt','changed'); } catch(e) { writeDenied=['EROFS','EACCES','EPERM'].includes(e.code); }
try { await readFile('/host-sentinel.txt'); } catch(e) { hostDenied=['ENOENT','EACCES','EPERM'].includes(e.code); }
try { await readFile('/input/../host-sentinel.txt'); } catch(e) { readDenied=['ENOENT','EACCES','EPERM'].includes(e.code); }
if(Object.values(networkInterfaces()).flat().some(i=>i&&!i.internal)) throw new Error('unexpected network interface');
networkDenied = await new Promise(resolve=>{const socket=net.connect({host:'192.0.2.1',port:9});const timer=setTimeout(()=>{socket.destroy();resolve(false)},500);socket.on('error',e=>{clearTimeout(timer);resolve(['ENETUNREACH','EHOSTUNREACH','EPERM','EACCES'].includes(e.code))});socket.on('connect',()=>{clearTimeout(timer);socket.destroy();resolve(false)})});
async function first(paths) {for(const p of paths)try{return (await readFile(p,'utf8')).trim()}catch{}throw new Error('missing enforced cgroup')}
const memory=await first(['/sys/fs/cgroup/memory.max','/sys/fs/cgroup/memory/memory.limit_in_bytes']);
const pids=await first(['/sys/fs/cgroup/pids.max','/sys/fs/cgroup/pids/pids.max']);
const cpu=await first(['/sys/fs/cgroup/cpu.max','/sys/fs/cgroup/cpu/cpu.cfs_quota_us']);
const fixture=await readFile('/input/fixture.txt','utf8');
await writeFile('/output/allowed.txt','bounded');
const allowedEnv=['PATH','HOSTNAME','HOME','TMPDIR','NODE_ENV','NODE_VERSION','YARN_VERSION'];
const envClean=Object.keys(process.env).every(k=>allowedEnv.includes(k));
process.stdout.write(JSON.stringify({node:process.versions.node,memory,pids,cpu,fixture,writeDenied,hostDenied,readDenied,networkDenied,envClean}));
`;
async function stageLegacyModules(input: string, modules: LegacyGraphRequest['modules']) {
  const moduleRoot = join(input, 'modules');
  await mkdir(moduleRoot, { mode: 0o755 });
  await writeFile(join(moduleRoot, 'package.json'), '{"type":"module"}', {
    mode: 0o444,
    flag: 'wx',
  });
  for (const module of modules) {
    const file = join(moduleRoot, module.path);
    await mkdir(dirname(file), { recursive: true, mode: 0o755 });
    await writeFile(file, module.code, { mode: 0o444, flag: 'wx' });
  }
}

async function stagePinnedCompiler(
  input: string,
  compilerDirectory: string,
  files = COMPILER_FILES as typeof COMPILER_FILES | typeof X64_COMPILER_FILES,
) {
  const compiler = join(input, 'compiler');
  await mkdir(compiler, { mode: 0o755 });
  for (const pin of files) {
    const bytes = await readFile(join(compilerDirectory, pin.name));
    if (bytes.length !== pin.bytes || sha(bytes) !== pin.sha256) return false;
    await writeFile(join(compiler, pin.name), bytes, { mode: pin.name === 'tsc' ? 0o555 : 0o444 });
  }
  await chmod(compiler, 0o555);
  return true;
}

const LEGACY_COMPILER_PROGRAM = String.raw`
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
const result = spawnSync('/input/compiler/tsc', ['--project', '/input/tsconfig.json', '--pretty', 'false'], {
  env:{PATH:'/usr/bin:/bin',GOMAXPROCS:'1',GOMEMLIMIT:'128MiB'},
  encoding:'utf8', timeout:3500, maxBuffer:65536,
});
const hash = value => createHash('sha256').update(value ?? '').digest('hex');
const passed = result.status === 0 && result.signal === null && !result.error;
process.stdout.write(JSON.stringify({
  passed, exitCode:result.status, signal:result.signal, processError:!!result.error,
  stdoutHash:hash(result.stdout), stderrHash:hash(result.stderr),
  diagnosticCodes:[...new Set([...(result.stdout ?? '').matchAll(/error TS([0-9]+):/g)].map(match=>Number(match[1])))],
  resolvedFiles:passed ? result.stdout.trim().split(/\r?\n/) : [],
}));
`;

const FULL_COMPILER_PROGRAM = String.raw`
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
const expected = JSON.parse(readFileSync('/input/expected.json', 'utf8'));
const result = spawnSync('/input/compiler/tsc', ['--project', '/input/tsconfig.json', '--pretty', 'false'], {
  env:{PATH:'/usr/bin:/bin',GOMAXPROCS:'1',GOMEMLIMIT:'128MiB'},
  encoding:'utf8', timeout:3500, maxBuffer:524288,
});
const resolved = result.status === 0 && !result.error ? result.stdout.trim().split(/\r?\n/).sort() : [];
const matches = JSON.stringify(resolved) === JSON.stringify(expected);
process.stdout.write(JSON.stringify({
  exitCode: result.status, processError: !!result.error, matches, files: resolved.length,
  resolutionHash: createHash('sha256').update(JSON.stringify(resolved)).digest('hex'),
  diagnosticCodes: [...new Set([...(result.stdout ?? '').matchAll(/error TS([0-9]+):/g)].map(match => +match[1]))],
}));
`;
const FULL_COMPILER_OPTIONS = {
  noEmit: true,
  listFiles: true,
  strict: true,
  exactOptionalPropertyTypes: true,
  noUncheckedIndexedAccess: true,
  verbatimModuleSyntax: true,
  module: 'NodeNext',
  target: 'ES2023',
  types: ['node'],
  skipLibCheck: true,
};

interface JobResult {
  result: CommandResult;
  inspection: unknown;
  cleanupConfirmed: boolean;
}
export function createParserIsolation(rawConfig?: IsolationConfig) {
  const {
    executeLegacyBaselineDigest: _baseline,
    compileFullSnapshot: _fullCompile,
    ...runtime
  } = createIsolation(rawConfig === undefined ? null : IsolationConfigSchema.parse(rawConfig));
  return runtime;
}

const hostedRuntime = {
  schemaVersion: 1,
  dockerBinary: '/usr/bin/docker',
  socketPath: '/var/run/docker.sock',
  image: ISOLATION_IMAGE,
  nodeVersion: '24.22.0',
  architecture: 'amd64',
} as const;

// Keep the production/Mac configuration schema and its receipts unchanged.
export function createHostedParserQualification() {
  const { verify, compile, execute } = createIsolation(hostedRuntime);
  return { verify, compile, execute };
}

export function createHostedLegacyReplay() {
  const { verify, executeLegacyBaselineDigest, compileFullSnapshot } = createIsolation({
    ...hostedRuntime,
    image: HOSTED_LEGACY_REPLAY_IMAGE,
    savedGraph: true,
  });
  return { verify, executeLegacyBaselineDigest, compileFullSnapshot };
}

/** Fixed GitHub-hosted profile, never derived from model input or runner parameters. */
export function createHostedVenueIsolation() {
  const { verify, compileTransition, executeGraphDigest } = createIsolation({
    ...hostedRuntime,
    image: HOSTED_LEGACY_REPLAY_IMAGE,
  });
  return {
    async verify(
      signal?: AbortSignal,
      recordFailure?: (probe: { name: string; exitCode: number | null }) => void,
    ) {
      let proof = await verify(signal);
      if (!proof.verified)
        recordFailure?.(proof.failedProbe ?? { name: proof.code, exitCode: null });
      if (proof.code === 'capability-failed' && !signal?.aborted) {
        await delay(10_000, undefined, { signal }).catch((error) => {
          if (!signal?.aborted) throw error;
        });
        if (!signal?.aborted) {
          proof = await verify(signal);
          if (!proof.verified)
            recordFailure?.(proof.failedProbe ?? { name: proof.code, exitCode: null });
        }
      }
      return proof;
    },
    compileTransition,
    executeGraphDigest,
  };
}

export function matchesVenueCompiler(image: unknown, architecture: unknown, filesHash: unknown) {
  return (
    (image === ISOLATION_IMAGE &&
      architecture === 'arm64' &&
      filesHash === sha(JSON.stringify(COMPILER_FILES))) ||
    (image === HOSTED_LEGACY_REPLAY_IMAGE &&
      architecture === 'amd64' &&
      filesHash === sha(JSON.stringify(X64_COMPILER_FILES)))
  );
}

export function createLegacyBaselineIsolation(rawConfig: IsolationConfig) {
  const config = {
    ...IsolationConfigSchema.parse(rawConfig),
    image: LEGACY_BASELINE_IMAGE,
  } as const;
  const { verify, executeLegacyBaselineDigest, compileFullSnapshot } = createIsolation(config);
  return { verify, executeLegacyBaselineDigest, compileFullSnapshot };
}

export function createLegacySavedGraphIsolation(
  rawConfig: IsolationConfig,
  limits?: { fileBytes: number; tmpfsBytes: number },
) {
  const nativeControl =
    limits &&
    z
      .strictObject({
        fileBytes: z.number().int().min(8192).max(LEGACY_SAVED_GRAPH_CAPTURE_BYTES),
        tmpfsBytes: z.number().int().min(32768).max(LEGACY_SAVED_GRAPH_TMPFS_BYTES),
      })
      .parse(limits);
  const config = {
    ...IsolationConfigSchema.parse(rawConfig),
    image: LEGACY_BASELINE_IMAGE,
    savedGraph: true,
    ...(nativeControl && { nativeControl }),
  } as const;
  const { verify, executeLegacyBaselineDigest, compileFullSnapshot } = createIsolation(config);
  return { verify, executeLegacyBaselineDigest, compileFullSnapshot };
}

function createIsolation(config: RuntimeConfig | null) {
  let verified: Extract<IsolationStatus, { verified: true }> | null = null;
  let cleanupPending = false;
  const unavailable = (
    code: Extract<IsolationStatus, { verified: false }>['code'],
    failedProbe?: { name: string; exitCode: number | null },
  ): IsolationStatus => ({
    verified: false,
    code,
    version: ISOLATION_VERSION,
    ...(failedProbe && { failedProbe }),
  });
  async function prerequisite(
    configDirectory: string,
    signal?: AbortSignal,
  ): Promise<IsolationStatus> {
    if (!config) return unavailable('runtime-unconfigured');
    try {
      const path = await realpath(config.socketPath),
        info = await stat(path);
      if (!info.isSocket()) return unavailable('socket-unavailable');
      if (info.uid !== process.getuid?.()) return unavailable('foreign-socket');
    } catch {
      return unavailable('socket-unavailable');
    }
    const server = await command(
      config.dockerBinary,
      ['--host', `unix://${config.socketPath}`, 'version', '--format', '{{json .Server}}'],
      configDirectory,
      4000,
      ISOLATION_LIMITS.outputBytes,
      signal,
    );
    if (server.code !== 0 || server.timedOut || server.outputExceeded)
      return unavailable('daemon-unavailable', { name: 'daemon-version', exitCode: server.code });
    const image = await command(
      config.dockerBinary,
      ['--host', `unix://${config.socketPath}`, 'image', 'inspect', config.image],
      configDirectory,
      4000,
      ISOLATION_LIMITS.outputBytes,
      signal,
    );
    if (image.code !== 0 || image.timedOut || image.outputExceeded)
      return unavailable('image-unavailable', { name: 'image-inspect', exitCode: image.code });
    try {
      const details = JSON.parse(image.stdout.toString()) as {
        Id: string;
        Architecture: string;
        Os: string;
        RepoDigests: string[];
      }[];
      const item = details[0];
      if (
        !item ||
        item.Architecture !== config.architecture ||
        item.Os !== 'linux' ||
        !/^sha256:[a-f0-9]{64}$/.test(item.Id) ||
        !item.RepoDigests?.some((d) => d.endsWith(config.image.slice(config.image.indexOf('@'))))
      )
        return unavailable('image-unavailable');
      return {
        verified: true,
        code: 'verified',
        version: ISOLATION_VERSION,
        imageId: item.Id,
        image: config.image,
        architecture: config.architecture,
        serverVersion: String(JSON.parse(server.stdout.toString()).Version),
        probeHashes: [],
        probes: [],
      };
    } catch {
      return unavailable('image-unavailable');
    }
  }
  async function job(
    directory: string,
    configDirectory: string,
    entry: 'runner.mjs' | 'probe.mjs' | 'compile.mjs' | 'graph-digest-runner.mjs',
    wallMs: number = ISOLATION_LIMITS.wallMs,
    signal?: AbortSignal,
  ): Promise<JobResult> {
    if (!config) throw new Error('Isolation not configured');
    const name = `ble-parser-${randomUUID()}`;
    let inspection: unknown = null;
    let result: CommandResult = {
      code: null,
      signal: null,
      stdout: Buffer.alloc(0),
      stderr: Buffer.alloc(0),
      timedOut: false,
      outputExceeded: false,
      cancelled: false,
    };
    let cleanupConfirmed = false;
    try {
      const created = await command(
        config.dockerBinary,
        dockerCreateArguments(config, name, directory, entry),
        configDirectory,
        4000,
        ISOLATION_LIMITS.outputBytes,
        signal,
      );
      if (created.code !== 0 || created.timedOut || created.outputExceeded)
        throw new Error('Container creation failed', { cause: created.code });
      const inspected = await command(
        config.dockerBinary,
        ['--host', `unix://${config.socketPath}`, 'inspect', name],
        configDirectory,
        4000,
        ISOLATION_LIMITS.outputBytes,
        signal,
      );
      if (inspected.code !== 0 || inspected.timedOut || inspected.outputExceeded)
        throw new Error('Container inspection failed', { cause: inspected.code });
      inspection = JSON.parse(inspected.stdout.toString());
      const limits = jobLimits(config, entry);
      if (!safeContainerInspection(inspection, directory, limits.fileBytes, limits.tmpfsBytes))
        throw new Error('Container limits differ from required policy');
      result = await command(
        config.dockerBinary,
        ['--host', `unix://${config.socketPath}`, 'start', '--attach', name],
        configDirectory,
        wallMs,
        ISOLATION_LIMITS.outputBytes,
        signal,
      );
    } finally {
      // Killing only the client would leave a daemon-owned container running. Always remove the exact created name.
      const removed = await command(
        config.dockerBinary,
        ['--host', `unix://${config.socketPath}`, 'rm', '--force', name],
        configDirectory,
        4000,
      );
      cleanupConfirmed = removed.code === 0;
      cleanupPending ||= !cleanupConfirmed;
    }
    return { result, inspection, cleanupConfirmed };
  }
  async function verify(signal?: AbortSignal): Promise<IsolationStatus> {
    verified = null;
    if (!config || cleanupPending || signal?.aborted)
      return unavailable(
        config ? 'capability-failed' : 'runtime-unconfigured',
        cleanupPending ? { name: 'cleanup', exitCode: null } : undefined,
      );
    const root = await mkdtemp(join(tmpdir(), 'ble-parser-verify-'));
    let name = 'setup',
      exitCode: number | null = null;
    const failed = () => unavailable('capability-failed', { name, exitCode });
    try {
      const cfg = join(root, 'docker-config');
      await mkdir(cfg, { mode: 0o700 });
      const runtime = await prerequisite(cfg, signal);
      if (!runtime.verified) return runtime;
      const input = join(root, 'input');
      await mkdir(input, { mode: 0o755 });
      await writeFile(join(root, 'host-sentinel.txt'), 'SYNTHETIC-HOST-SENTINEL-NO-CREDENTIALS', {
        mode: 0o600,
      });
      await writeFile(join(input, 'fixture.txt'), 'read-only-fixture', { mode: 0o444 });
      await writeFile(join(input, 'probe.mjs'), CAPABILITY_PROBE, { mode: 0o444 });
      await chmod(input, 0o555);
      name = 'filesystem-network-env-cgroup';
      const capability = await job(input, cfg, 'probe.mjs', ISOLATION_LIMITS.wallMs, signal);
      exitCode = capability.result.code;
      if (
        !capability.cleanupConfirmed ||
        capability.result.code !== 0 ||
        capability.result.outputExceeded ||
        capability.result.timedOut
      )
        return failed();
      const proof = z
        .strictObject({
          node: z.literal('24.22.0'),
          memory: z.literal(String(ISOLATION_LIMITS.memoryBytes)),
          pids: z.literal(String(ISOLATION_LIMITS.pids)),
          cpu: z.string(),
          fixture: z.literal('read-only-fixture'),
          writeDenied: z.literal(true),
          hostDenied: z.literal(true),
          readDenied: z.literal(true),
          networkDenied: z.literal(true),
          envClean: z.literal(true),
        })
        .parse(JSON.parse(capability.result.stdout.toString()));
      if (proof.cpu === 'max' || proof.cpu.startsWith('max ') || +proof.cpu.split(' ')[0]! <= 0)
        return failed();
      const hashes = [sha(CAPABILITY_PROBE), sha(capability.result.stdout)];
      const probes: ProbeResult[] = [
        {
          id: 'filesystem-network-env-cgroup',
          code: capability.result.code,
          signal: capability.result.signal,
          timedOut: capability.result.timedOut,
          outputExceeded: capability.result.outputExceeded,
          cleanupConfirmed: capability.cleanupConfirmed,
          programHash: sha(CAPABILITY_PROBE),
          stdoutHash: sha(capability.result.stdout),
        },
      ];
      async function probe(id: string, source: string, wallMs: number = ISOLATION_LIMITS.wallMs) {
        name = id;
        exitCode = null;
        const directory = join(root, `probe-${randomUUID()}`);
        await mkdir(directory, { mode: 0o755 });
        await writeFile(join(directory, 'probe.mjs'), source, { mode: 0o444 });
        await chmod(directory, 0o555);
        const result = await job(directory, cfg, 'probe.mjs', wallMs, signal);
        exitCode = result.result.code;
        if (!result.cleanupConfirmed) throw new Error('Probe cleanup unconfirmed');
        probes.push({
          id,
          code: result.result.code,
          signal: result.result.signal,
          timedOut: result.result.timedOut,
          outputExceeded: result.result.outputExceeded,
          cleanupConfirmed: result.cleanupConfirmed,
          programHash: sha(source),
          stdoutHash: sha(result.result.stdout),
        });
        hashes.push(
          sha(source),
          sha(
            JSON.stringify({
              code: result.result.code,
              signal: result.result.signal,
              timedOut: result.result.timedOut,
              outputExceeded: result.result.outputExceeded,
              stdoutHash: sha(result.result.stdout),
            }),
          ),
        );
        return result.result;
      }
      // These programs are host-authored synthetic probes, never historical model output.
      const memory = await probe(
        'memory',
        'const buffers=[]; for(;;) buffers.push(Buffer.alloc(32*1024*1024,1));',
      );
      if (memory.code !== 137 || memory.timedOut || memory.outputExceeded) return failed();
      const cpu = await probe('cpu', 'for(;;){}');
      if (![137, 152].includes(cpu.code ?? -1) || cpu.timedOut || cpu.outputExceeded)
        return failed();
      const wall = await probe('wall', 'setInterval(()=>{},1000);', 1000);
      if (!wall.timedOut || wall.outputExceeded) return failed();
      const output = await probe('output', 'for(;;) process.stdout.write("x".repeat(8192));');
      if (!output.outputExceeded) return failed();
      const fileBytes = fileLimit(config);
      const file = await probe(
        'file',
        `import {open} from "node:fs/promises";
const f = await open("/output/capture", "w");
try {
  const full = await f.write(Buffer.alloc(${fileBytes}));
  if (full.bytesWritten !== ${fileBytes}) throw new Error("File cap is too small");
  try {
    await f.write(Buffer.from([1]));
    process.exitCode = 1;
  } catch (e) {
    if (e.code !== "EFBIG") throw e;
    process.stdout.write("file-cap:${fileBytes}");
  }
} finally {
  await f.close();
}`,
      );
      if (file.code !== 0 || file.stdout.toString() !== `file-cap:${fileBytes}`) return failed();
      const pids = await probe(
        'pids',
        'import {spawn} from "node:child_process"; const children=[]; let blocked=false; for(let i=0;i<40;i++){ const child=spawn("/bin/sleep",["3"],{stdio:"ignore"}); children.push(child); await new Promise(r=>{child.once("spawn",r);child.once("error",e=>{blocked ||= e.code==="EAGAIN";r()})}); } for(const child of children)child.kill("SIGKILL"); if(!blocked)process.exitCode=1; else process.stdout.write("pid-cap");',
      );
      if (pids.code !== 0 || pids.stdout.toString() !== 'pid-cap') return failed();
      verified = { ...runtime, probeHashes: hashes, probes };
      return verified;
    } catch (error) {
      if (error instanceof Error && typeof error.cause === 'number') exitCode = error.cause;
      return failed();
    } finally {
      await removeStage(root);
    }
  }
  async function execute<T>(
    raw: ParserRequest,
    output: z.ZodType<T>,
    signal?: AbortSignal,
  ): Promise<
    | { status: 'accepted'; value: T; candidateHash: string; fixtureHashes: string[] }
    | { status: 'unavailable' | 'rejected'; code: string }
  > {
    const request = ParserRequestSchema.parse(raw);
    return executeRequest(request, output, false, signal);
  }
  async function executeGraphDigest(
    raw: GraphRequest,
    signal?: AbortSignal,
    expectedHelperClosureHash?: string,
    expectedEngineHash?: string,
    pages?: GraphPages,
  ) {
    const request = GraphRequestSchema.parse(raw);
    return executeRequest(request, GraphDigestSchema, true, signal, undefined, {}, undefined, {
      expectedHelperClosureHash,
      expectedEngineHash,
      pages,
    });
  }
  async function executeLegacyGraphDigest(
    raw: LegacyGraphRequest,
    signal?: AbortSignal,
    packageLocations: LegacyPackageLocations = {},
  ) {
    const request = LegacyGraphRequestSchema.parse(raw);
    return executeRequest(request, GraphDigestSchema, true, signal, request, packageLocations);
  }
  async function executeLegacyBaselineDigest(
    raw: GraphRequest,
    bundle: Uint8Array,
    expectedBundleHash: string,
    signal?: AbortSignal,
  ) {
    const request = GraphRequestSchema.parse(raw);
    if (bundle.byteLength === 0 || bundle.byteLength > BASELINE_BUNDLE_LIMIT) {
      return { status: 'rejected' as const, code: 'baseline-bundle-size' };
    }
    const bytes = Buffer.from(bundle);
    if (sha(bytes) !== expectedBundleHash)
      return { status: 'rejected' as const, code: 'baseline-bundle-pin-mismatch' };
    return executeRequest(request, GraphDigestSchema, true, signal, undefined, {}, bytes);
  }
  async function executeRequest<T>(
    request: ParserRequest | GraphRequest,
    output: z.ZodType<T>,
    graphDigest: boolean,
    signal?: AbortSignal,
    legacy?: LegacyGraphRequest,
    packageLocations: LegacyPackageLocations = {},
    baselineBundle?: Buffer,
    venueGraph?: {
      expectedHelperClosureHash: string | undefined;
      expectedEngineHash: string | undefined;
      pages: GraphPages | undefined;
    },
  ): Promise<
    | { status: 'accepted'; value: T; candidateHash: string; fixtureHashes: string[] }
    | { status: 'unavailable' | 'rejected'; code: string }
  > {
    if (!verified || cleanupPending || !config || signal?.aborted)
      return { status: 'unavailable', code: 'verified-isolation-required' };
    const root = await mkdtemp(join(tmpdir(), 'ble-parser-job-'));
    try {
      const cfg = join(root, 'docker-config');
      await mkdir(cfg, { mode: 0o700 });
      const runtime = await prerequisite(cfg, signal);
      if (
        !runtime.verified ||
        runtime.imageId !== verified.imageId ||
        runtime.serverVersion !== verified.serverVersion
      ) {
        verified = null;
        return { status: 'unavailable', code: 'runtime-changed' };
      }
      const input = join(root, 'input');
      await mkdir(input, { mode: 0o755 });
      const artifactFile =
        request.artifact.language === 'javascript-module' ? 'candidate.mjs' : 'candidate.mts';
      await writeFile(join(input, artifactFile), request.artifact.code, { mode: 0o444 });
      if (baselineBundle)
        await writeFile(join(input, BASELINE_ARTIFACT), baselineBundle, {
          mode: 0o444,
          flag: 'wx',
        });
      if (venueGraph) {
        const staged = await stageVenueParsing(input);
        if (!staged) return { status: 'unavailable', code: 'venue-helper-package-pin-mismatch' };
        if (venueGraph.expectedHelperClosureHash && staged !== venueGraph.expectedHelperClosureHash)
          return { status: 'unavailable', code: 'venue-helper-closure-drift' };
        if (!(await stageVenueEngine(input, venueGraph.expectedEngineHash)))
          return { status: 'unavailable', code: 'venue-engine-drift' };
        const { pages } = venueGraph;
        if (pages) {
          if (pages.hashes.length > MAX_VENUE_GRAPH_REQUESTS)
            return { status: 'rejected', code: 'graph-page-count' };
          const directory = join(input, 'pages');
          await mkdir(directory, { mode: 0o755 });
          let bytes = 0;
          for (const [index, hash] of pages.hashes.entries()) {
            signal?.throwIfAborted();
            const body = await pages.read(hash);
            bytes += body.length;
            if (
              body.length > venueResponseLimit(pages.sourceId) ||
              bytes > MAX_VENUE_GRAPH_BYTES ||
              sha(body) !== hash
            )
              return { status: 'rejected', code: 'graph-page-hash-or-size' };
            await writeFile(join(directory, String(index)), body, { mode: 0o444 });
          }
          await chmod(directory, 0o555);
        }
      }
      if (legacy) {
        await stageLegacyModules(input, legacy.modules);
        if (
          legacy.packageSpecifier &&
          !(await stageLegacyPackage(
            join(input, 'modules'),
            legacy.packageSpecifier,
            packageLocations,
            'runtime',
          ))
        ) {
          return { status: 'unavailable', code: 'package-pin-mismatch' };
        }
      }
      for (const f of request.fixtures)
        await writeFile(join(input, `${f.id}.txt`), f.body, { mode: 0o444 });
      await writeFile(
        join(input, 'request.json'),
        JSON.stringify({
          artifactFile,
          fixtures: request.fixtures.map((f) => ({
            id: f.id,
            file: `${f.id}.txt`,
            pageCount: venueGraph?.pages?.hashes.length,
          })),
        }),
        { mode: 0o444 },
      );
      const entry = graphDigest ? 'graph-digest-runner.mjs' : 'runner.mjs';
      await writeFile(join(input, entry), graphDigest ? GRAPH_DIGEST_RUNNER : RUNNER, {
        mode: 0o444,
      });
      await chmod(input, 0o555);
      const run = await job(input, cfg, entry, ISOLATION_LIMITS.wallMs, signal);
      if (!run.cleanupConfirmed) {
        verified = null;
        return { status: 'unavailable', code: 'container-cleanup-unconfirmed' };
      }
      const failureCode = graphDigest
        ? graphProcessFailureCode(run.result)
        : run.result.outputExceeded ||
            run.result.timedOut ||
            run.result.cancelled ||
            run.result.code !== 0
          ? run.result.cancelled
            ? 'cancelled'
            : run.result.outputExceeded
              ? 'output-cap'
              : run.result.timedOut
                ? 'wall-time-cap'
                : 'candidate-failed'
          : null;
      if (failureCode !== null) return { status: 'rejected', code: failureCode };
      let value: unknown;
      try {
        value = JSON.parse(run.result.stdout.toString());
      } catch {
        return { status: 'rejected', code: 'invalid-json' };
      }
      const envelope = z
        .strictObject({
          schemaVersion: z.literal(1),
          results: z.array(z.strictObject({ fixtureId: z.string(), value: z.unknown() })),
        })
        .safeParse(value);
      if (
        !envelope.success ||
        envelope.data.results.length !== request.fixtures.length ||
        envelope.data.results.some((row, index) => row.fixtureId !== request.fixtures[index]!.id)
      )
        return { status: 'rejected', code: 'fixture-result-mismatch' };
      const parsed = output.safeParse(value);
      if (!parsed.success) return { status: 'rejected', code: 'invalid-output' };
      return {
        status: 'accepted',
        value: parsed.data,
        candidateHash: request.artifact.sha256,
        fixtureHashes: request.fixtures.map((f) => f.sha256),
      };
    } catch {
      return { status: 'rejected', code: 'isolation-failed' };
    } finally {
      await removeStage(root);
    }
  }
  async function compileArtifact(
    rawArtifact: ParserRequest['artifact'],
    compilerDirectory: string,
    entrypoint: 'parse' | 'transition' | 'legacy-transition',
    signal?: AbortSignal,
    retainDiagnostics?: (stdout: string) => void,
  ) {
    const artifact = ParserRequestSchema.shape.artifact.parse(rawArtifact);
    if (
      sha(artifact.code) !== artifact.sha256 ||
      Buffer.byteLength(artifact.code) > ISOLATION_LIMITS.artifactBytes
    )
      throw new Error('Invalid artifact');
    if (!verified || cleanupPending || !config || signal?.aborted)
      return { status: 'unavailable' as const, code: 'verified-isolation-required' };
    const root = await mkdtemp(join(tmpdir(), 'ble-parser-compile-'));
    try {
      const cfg = join(root, 'docker-config');
      await mkdir(cfg, { mode: 0o700 });
      const runtime = await prerequisite(cfg, signal);
      if (
        !runtime.verified ||
        runtime.imageId !== verified.imageId ||
        runtime.serverVersion !== verified.serverVersion
      ) {
        verified = null;
        return { status: 'unavailable' as const, code: 'runtime-changed' };
      }
      const input = join(root, 'input');
      await mkdir(input, { mode: 0o755 });
      const compilerFiles = config.architecture === 'amd64' ? X64_COMPILER_FILES : COMPILER_FILES;
      if (!(await stagePinnedCompiler(input, compilerDirectory, compilerFiles))) {
        return { status: 'unavailable' as const, code: 'compiler-pin-mismatch' };
      }
      if (
        entrypoint === 'transition' &&
        sha(TRANSITION_COMPILE_CHECK) !== TRANSITION_CONTRACT_SHA256
      ) {
        return { status: 'unavailable' as const, code: 'compiler-pin-mismatch' };
      }
      const filename =
        artifact.language === 'javascript-module' ? 'candidate.mjs' : 'candidate.mts';
      await writeFile(join(input, filename), artifact.code, { mode: 0o444 });
      let contract = TRANSITION_COMPILE_CHECK;
      if (entrypoint === 'parse') {
        contract = `import { parse } from './candidate.mjs'; const parser: (input: Readonly<{fixtureId: string; body: string}>) => unknown = parse; void parser;`;
      } else if (entrypoint === 'legacy-transition') {
        const helperKeys = Object.keys(
          venueParsingHelpers(() => {
            throw new Error('type-check only');
          }),
        )
          .map((key) => JSON.stringify(key))
          .join('|');
        contract = `import { transition } from './candidate.mjs'; const parser: (input: unknown, helpers: Readonly<{sha256:(text:string)=>string} & Record<${helperKeys},never>>) => unknown = transition; void parser;`;
      }
      await writeFile(join(input, 'contract.mts'), contract, { mode: 0o444 });
      const compilerOptions = STRICT_ARTIFACT_COMPILER_OPTIONS;
      await writeFile(
        join(input, 'tsconfig.json'),
        JSON.stringify({ compilerOptions, files: [filename, 'contract.mts'] }),
        { mode: 0o444 },
      );
      const diagnostics = retainDiagnostics
        ? ',stdout:!r.error&&r.status!==0&&Buffer.byteLength(r.stdout)<=8192?r.stdout:null'
        : '';
      const program = `import { spawnSync } from 'node:child_process'; import {createHash} from 'node:crypto'; const r=spawnSync('/input/compiler/tsc',['--project','/input/tsconfig.json','--pretty','false'],{env:{PATH:'/usr/bin:/bin',GOMAXPROCS:'1',GOMEMLIMIT:'128MiB'},encoding:'utf8',timeout:3500,maxBuffer:65536}); const hash=s=>createHash('sha256').update(s??'').digest('hex'); process.stdout.write(JSON.stringify({exitCode:r.status,signal:r.signal,error:r.error?'compiler-process-failed':null,stdoutHash:hash(r.stdout),stderrHash:hash(r.stderr)${diagnostics}}));`;
      await writeFile(join(input, 'compile.mjs'), program, { mode: 0o444 });
      await chmod(input, 0o555);
      const run = await job(input, cfg, 'compile.mjs', ISOLATION_LIMITS.wallMs, signal);
      if (!run.cleanupConfirmed) {
        verified = null;
        return { status: 'unavailable' as const, code: 'container-cleanup-unconfirmed' };
      }
      if (run.result.code !== 0 || run.result.outputExceeded || run.result.timedOut)
        return { status: 'rejected' as const, code: 'compiler-container-failed' };
      const { stdout, ...result } = z
        .strictObject({
          exitCode: z.number().int().nullable(),
          signal: z.string().nullable(),
          error: z.string().nullable(),
          stdoutHash: z.string().regex(/^[a-f0-9]{64}$/),
          stderrHash: z.string().regex(/^[a-f0-9]{64}$/),
          ...(retainDiagnostics && { stdout: z.string().max(8192).nullable() }),
        })
        .parse(JSON.parse(run.result.stdout.toString()));
      if (
        typeof stdout === 'string' &&
        Buffer.byteLength(stdout) <= 8192 &&
        sha(stdout) === result.stdoutHash
      )
        retainDiagnostics?.(stdout);
      return {
        status:
          result.exitCode === 0 && result.signal === null && result.error === null
            ? ('passed' as const)
            : ('rejected' as const),
        code: result.exitCode === 0 ? 'strict-compilation-passed' : 'strict-compilation-failed',
        candidateHash: artifact.sha256,
        compilerVersion: COMPILER_VERSION,
        compilerFilesHash: sha(JSON.stringify(compilerFiles)),
        commandHash: sha(program),
        configurationHash: sha(JSON.stringify(compilerOptions)),
        contractHash: sha(contract),
        ...result,
      };
    } catch {
      return { status: 'unavailable' as const, code: 'compiler-unavailable' };
    } finally {
      await removeStage(root);
    }
  }
  async function compileLegacyGraph(
    raw: z.infer<typeof LegacyCompileRequestSchema>,
    compilerDirectory: string,
    signal?: AbortSignal,
    packageLocations: LegacyPackageLocations = {},
  ) {
    const request = LegacyCompileRequestSchema.parse(raw);
    if (!verified || cleanupPending || !config || signal?.aborted) {
      return { status: 'unavailable' as const, code: 'verified-isolation-required' };
    }
    const root = await mkdtemp(join(tmpdir(), 'ble-legacy-compile-'));
    try {
      const cfg = join(root, 'docker-config');
      await mkdir(cfg, { mode: 0o700 });
      const runtime = await prerequisite(cfg, signal);
      if (
        !runtime.verified ||
        runtime.imageId !== verified.imageId ||
        runtime.serverVersion !== verified.serverVersion
      ) {
        verified = null;
        return { status: 'unavailable' as const, code: 'runtime-changed' };
      }
      const input = join(root, 'input');
      await mkdir(input, { mode: 0o755 });
      if (!(await stagePinnedCompiler(input, compilerDirectory))) {
        return { status: 'unavailable' as const, code: 'compiler-pin-mismatch' };
      }
      await stageLegacyModules(input, request.modules);
      const includeDecodeDeclarations =
        request.packageSpecifier === 'entities/lib/decode.js' ||
        request.includeDecodeDeclarations === true;
      if (
        request.packageSpecifier &&
        !(await stageLegacyPackage(
          join(input, 'modules'),
          request.packageSpecifier,
          packageLocations,
          'compile',
          includeDecodeDeclarations,
        ))
      ) {
        return { status: 'unavailable' as const, code: 'package-pin-mismatch' };
      }
      const specifier = './modules/' + request.entry.slice(0, -3) + '.js';
      const contract = request.adapterExport
        ? `import {${request.adapterExport} as adapter} from ${JSON.stringify(specifier)};
type Scope = {kind: 'all-published'} | {kind: 'date-bounded'; from: string | null; to: string | null};
type Response = {url: string; status: number; contentType: string | null; body: Uint8Array; attempts: number;
  capture: {sha256: string; bodyPath: string; provenancePath: string}};
const checked: {
  readonly definition: {readonly id: string};
  collect(request: {runId: string; scope: Scope}, services: {
    transport: Readonly<{get(url: string): Promise<Response>}>;
    clock(): string;
    referenceTime: string;
  }): Promise<unknown>;
} = adapter;
void checked;
`
        : `import {collect} from ${JSON.stringify(specifier)};
const checked: (transport: Readonly<{get(url: string): Promise<{url: string; status: number; body: string}>}>) => unknown = collect;
void checked;
`;
      const compilerOptions = {
        strict: true,
        noUncheckedIndexedAccess: true,
        exactOptionalPropertyTypes: true,
        noEmit: true,
        listFiles: true,
        types: [],
        lib: request.packageSpecifier === 'htmlparser2' ? ['ES2023', 'DOM'] : ['ES2023'],
        target: 'ES2023',
        module: 'NodeNext',
        moduleResolution: 'NodeNext',
        verbatimModuleSyntax: true,
        erasableSyntaxOnly: true,
        skipLibCheck: false,
      };
      await writeFile(join(input, 'contract.mts'), contract, { mode: 0o444 });
      await writeFile(
        join(input, 'tsconfig.json'),
        JSON.stringify({ compilerOptions, files: ['contract.mts'] }),
        { mode: 0o444 },
      );
      await writeFile(join(input, 'compile.mjs'), LEGACY_COMPILER_PROGRAM, { mode: 0o444 });
      await chmod(input, 0o555);
      const run = await job(input, cfg, 'compile.mjs', ISOLATION_LIMITS.wallMs, signal);
      if (!run.cleanupConfirmed) {
        verified = null;
        return { status: 'unavailable' as const, code: 'container-cleanup-unconfirmed' };
      }
      if (graphProcessFailureCode(run.result) !== null) {
        return { status: 'rejected' as const, code: 'compiler-container-failed' };
      }
      const result = z
        .strictObject({
          passed: z.boolean(),
          exitCode: z.number().int().nullable(),
          signal: z.string().nullable(),
          processError: z.boolean(),
          diagnosticCodes: z.array(z.number().int().positive()).max(128),
          stdoutHash: z.string().regex(/^[a-f0-9]{64}$/),
          stderrHash: z.string().regex(/^[a-f0-9]{64}$/),
          resolvedFiles: z.array(z.string().max(512)).max(320),
        })
        .parse(JSON.parse(run.result.stdout.toString()));
      if (
        result.processError ||
        result.signal !== null ||
        ![0, 1, 2].includes(result.exitCode ?? -1)
      ) {
        return { status: 'rejected' as const, code: 'compiler-process-failed' };
      }
      const resolved = new Set(result.resolvedFiles);
      const expected = request.modules.map((file) => '/input/modules/' + file.path);
      if (request.packageSpecifier)
        expected.push(
          ...legacyPackageDeclarations(request.packageSpecifier, includeDecodeDeclarations).map(
            (path) => '/input/modules/' + path,
          ),
        );
      const compilerFiles = new Set(
        COMPILER_FILES.filter((file) => file.name.endsWith('.d.ts')).map(
          (file) => '/input/compiler/' + file.name,
        ),
      );
      const matches =
        resolved.has('/input/contract.mts') &&
        expected.every((path) => resolved.has(path)) &&
        [...resolved].every(
          (path) =>
            path === '/input/contract.mts' || expected.includes(path) || compilerFiles.has(path),
        );
      const status = result.passed && matches ? ('passed' as const) : ('rejected' as const);
      return {
        status,
        code: !result.passed
          ? 'strict-compilation-failed'
          : matches
            ? 'strict-compilation-passed'
            : 'compiler-closure-mismatch',
        compilerVersion: COMPILER_VERSION,
        compilerFilesHash: sha(JSON.stringify(COMPILER_FILES)),
        configurationHash: sha(JSON.stringify(compilerOptions)),
        contractHash: sha(contract),
        sourceManifestHash: sha(
          JSON.stringify(request.modules.map((file) => ({ path: file.path, sha256: file.sha256 }))),
        ),
        resolvedFilesHash: sha(JSON.stringify([...resolved].sort())),
        stdoutHash: result.stdoutHash,
        stderrHash: result.stderrHash,
        diagnosticCodes: result.diagnosticCodes,
      };
    } catch {
      return { status: 'unavailable' as const, code: 'compiler-unavailable' };
    } finally {
      await removeStage(root);
    }
  }
  async function compileFullSnapshot(
    raw: FullCompileSnapshot,
    compilerDirectory: string,
    signal?: AbortSignal,
  ) {
    const snapshot = FullCompileSnapshotSchema.parse(raw);
    const libs = new Set(COMPILER_FILES.map((file) => 'compiler/' + file.name));
    if (
      snapshot.expected.some(
        (path) => path.startsWith('compiler/') && (!path.endsWith('.d.ts') || !libs.has(path)),
      )
    ) {
      return { status: 'rejected' as const, code: 'unknown-compiler-library' };
    }
    if (!verified || !config || cleanupPending || signal?.aborted) {
      return { status: 'unavailable' as const, code: 'verified-isolation-required' };
    }
    const root = await mkdtemp(join(tmpdir(), 'ble-full-compile-'));
    try {
      const cfg = join(root, 'docker-config');
      await mkdir(cfg, { mode: 0o700 });
      const runtime = await prerequisite(cfg, signal);
      if (
        !runtime.verified ||
        runtime.imageId !== verified.imageId ||
        runtime.serverVersion !== verified.serverVersion
      ) {
        verified = null;
        return { status: 'unavailable' as const, code: 'runtime-changed' };
      }
      const input = join(root, 'input');
      await mkdir(input, { mode: 0o755 });
      const compilerFiles = config.architecture === 'amd64' ? X64_COMPILER_FILES : COMPILER_FILES;
      if (!(await stagePinnedCompiler(input, compilerDirectory, compilerFiles))) {
        return { status: 'unavailable' as const, code: 'compiler-pin-mismatch' };
      }
      const sourceManifestHash = await stageFullCompileSnapshot(input, snapshot);
      const compilerOptions = {
        ...FULL_COMPILER_OPTIONS,
        typeRoots: ['./workspace/node_modules/@types'],
      };
      await writeFile(
        join(input, 'tsconfig.json'),
        JSON.stringify({
          compilerOptions,
          files: ['./workspace/' + snapshot.entry],
        }),
        { mode: 0o444 },
      );
      const expected = JSON.stringify(snapshot.expected.map((path) => '/input/' + path).sort());
      await writeFile(join(input, 'expected.json'), expected, { mode: 0o444 });
      await writeFile(join(input, 'compile.mjs'), FULL_COMPILER_PROGRAM, { mode: 0o444 });
      await chmod(input, 0o555);
      const run = await job(input, cfg, 'compile.mjs', ISOLATION_LIMITS.wallMs, signal);
      if (!run.cleanupConfirmed) {
        verified = null;
        return { status: 'unavailable' as const, code: 'container-cleanup-unconfirmed' };
      }
      if (graphProcessFailureCode(run.result) !== null)
        return { status: 'rejected' as const, code: 'compiler-container-failed' };
      const result = z
        .strictObject({
          exitCode: z.number().int().nullable(),
          processError: z.boolean(),
          matches: z.boolean(),
          files: z.number().int().nonnegative().max(1024),
          resolutionHash: z.string().regex(/^[a-f0-9]{64}$/),
          diagnosticCodes: z.array(z.number().int().positive()).max(128),
        })
        .parse(JSON.parse(run.result.stdout.toString()));
      const evidence = {
        ...result,
        sourceManifestHash,
        expectedResolutionHash: sha(expected),
        compilerVersion: COMPILER_VERSION,
        compilerFilesHash: sha(JSON.stringify(compilerFiles)),
        configurationHash: sha(JSON.stringify(compilerOptions)),
      };
      if (result.processError || ![0, 1, 2].includes(result.exitCode ?? -1)) {
        return { ...evidence, status: 'rejected' as const, code: 'compiler-process-failed' };
      }
      if (result.exitCode !== 0)
        return { ...evidence, status: 'rejected' as const, code: 'strict-compilation-failed' };
      if (!result.matches)
        return { ...evidence, status: 'rejected' as const, code: 'compiler-closure-mismatch' };
      return { ...evidence, status: 'passed' as const, code: 'strict-compilation-passed' };
    } catch {
      return { status: 'unavailable' as const, code: 'compiler-unavailable' };
    } finally {
      await removeStage(root);
    }
  }
  return {
    verify,
    execute,
    executeGraphDigest,
    executeLegacyGraphDigest,
    executeLegacyBaselineDigest,
    compileLegacyGraph,
    compileFullSnapshot,
    compile: (artifact: ParserRequest['artifact'], directory: string, signal?: AbortSignal) =>
      compileArtifact(artifact, directory, 'parse', signal),
    compileTransition: (
      artifact: ParserRequest['artifact'],
      directory: string,
      signal?: AbortSignal,
      retainDiagnostics?: (stdout: string) => void,
      format?: 'row-facts-v2' | 'state-machine-v1',
    ) =>
      compileArtifact(
        artifact,
        directory,
        format === 'state-machine-v1' ? 'legacy-transition' : 'transition',
        signal,
        retainDiagnostics,
      ),
  };
}
/** Inspect actual daemon config before starting any code; tests of arguments alone are not isolation proof. */
export function safeContainerInspection(
  raw: unknown,
  inputDirectory: string,
  fileBytes: number = ISOLATION_LIMITS.fileBytes,
  tmpfsBytes: number = ISOLATION_LIMITS.tmpfsBytes,
): boolean {
  const schema = z
    .array(
      z.object({
        Config: z.object({
          User: z.literal('65534:65534'),
          Entrypoint: z.array(z.string()),
          Env: z.array(z.string()),
        }),
        HostConfig: z.object({
          Init: z.literal(true),
          IpcMode: z.literal('private'),
          ShmSize: z.literal(1048576),
          Ulimits: z.array(z.object({ Name: z.string(), Soft: z.number(), Hard: z.number() })),
          NetworkMode: z.literal('none'),
          ReadonlyRootfs: z.literal(true),
          Privileged: z.literal(false),
          CapAdd: z.array(z.string()).nullable(),
          CapDrop: z.array(z.string()),
          SecurityOpt: z.array(z.string()),
          Memory: z.literal(ISOLATION_LIMITS.memoryBytes),
          MemorySwap: z.literal(ISOLATION_LIMITS.memoryBytes),
          NanoCpus: z.literal(1000000000),
          PidsLimit: z.literal(ISOLATION_LIMITS.pids),
          LogConfig: z.object({ Type: z.literal('none') }),
          Binds: z.array(z.string()).nullable(),
          Tmpfs: z.record(z.string(), z.string()),
        }),
        Mounts: z.array(
          z.object({
            Type: z.string(),
            Source: z.string(),
            Destination: z.string(),
            RW: z.boolean(),
          }),
        ),
      }),
    )
    .length(1);
  const parsed = schema.safeParse(raw);
  if (!parsed.success) return false;
  const item = parsed.data[0]!;
  const limits = new Map(item.HostConfig.Ulimits.map((limit) => [limit.Name, limit]));
  for (const [name, value] of [
    ['cpu', 2],
    ['fsize', fileBytes],
    ['nofile', 64],
    ['core', 0],
  ] as const)
    if (limits.get(name)?.Hard !== value || limits.get(name)?.Soft !== value) return false;
  const allowedEnv = new Set([
    'PATH',
    'HOSTNAME',
    'HOME',
    'TMPDIR',
    'NODE_ENV',
    'NODE_VERSION',
    'YARN_VERSION',
  ]);
  if (item.Config.Env.some((value) => !allowedEnv.has(value.split('=')[0]!))) return false;
  return (
    item.Config.Entrypoint.join() === '/usr/local/bin/node' &&
    !item.HostConfig.CapAdd?.length &&
    item.HostConfig.CapDrop.includes('ALL') &&
    item.HostConfig.SecurityOpt.some(
      (s) => s === 'no-new-privileges' || s === 'no-new-privileges=true',
    ) &&
    !item.HostConfig.Binds?.length &&
    Object.keys(item.HostConfig.Tmpfs).join() === '/output' &&
    item.HostConfig.Tmpfs['/output'] ===
      `rw,noexec,nosuid,nodev,size=${tmpfsBytes},uid=65534,gid=65534,mode=0700` &&
    item.Mounts.length === 1 &&
    item.Mounts[0]!.Type === 'bind' &&
    item.Mounts[0]!.Source === resolve(inputDirectory) &&
    item.Mounts[0]!.Destination === '/input' &&
    !item.Mounts[0]!.RW
  );
}
