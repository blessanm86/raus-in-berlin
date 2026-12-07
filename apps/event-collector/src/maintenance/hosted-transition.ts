import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmod, copyFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { stageVenueParsing, venueParsingClosureHash } from './venue-parsing-stage.js';
import pins from './hosted-transition-pins.json' with { type: 'json' };

export const HOSTED_TRANSITION_IMAGE = pins.image;
const docker = '/usr/bin/docker';
const endpoint = ['--host', 'unix:///var/run/docker.sock'];
const startupMs = 30_000;
const frameMs = 5_000;
const inputBytes = 16 * 1024 * 1024;
const outputBytes = 8 * 1024 * 1024 + Buffer.byteLength('{"value":}\n');
const worker = new URL(
  import.meta.url.endsWith('.ts')
    ? '../../dist/maintenance/hosted-transition-worker.js'
    : './hosted-transition-worker.js',
  import.meta.url,
);

type IsolationPhase = 'create' | 'start' | 'ready' | 'frame' | 'close';

export class GeneratedTransitionIsolationError extends Error {
  constructor(readonly phase: IsolationPhase) {
    super('generated-transition-isolation-failed');
  }
}

const supportedHost = () =>
  process.platform === 'linux' && process.arch === 'x64' && process.versions.node === pins.hostNode;

/** No container or transition has started. Only this discovery step can report unavailability. */
export async function hostedTransitionUnavailable() {
  if (!supportedHost()) return 'generated-runtime-host-unsupported' as const;
  const image = await promisify(execFile)(
    docker,
    [
      ...endpoint,
      'image',
      'inspect',
      '--format',
      '{{.Os}}/{{.Architecture}}',
      HOSTED_TRANSITION_IMAGE,
    ],
    {
      env: { PATH: '/usr/bin:/bin', HOME: '/nonexistent', DOCKER_CONFIG: '/nonexistent' },
      timeout: startupMs,
      killSignal: 'SIGKILL',
      maxBuffer: 16 * 1024,
    },
  ).catch(() => null);
  if (!image) return 'generated-runtime-image-unavailable' as const;
  if (image.stdout.trim() !== 'linux/amd64' || image.stderr)
    throw new GeneratedTransitionIsolationError('start');
  return null;
}

/** One isolate per graph: the host drives transport and receives only bounded JSON values. */
export async function withHostedTransition<T>(
  code: string,
  signal: AbortSignal,
  run: (transition: (input: unknown) => Promise<unknown>) => Promise<T>,
  helperHash?: string,
): Promise<T> {
  if (!supportedHost() || signal.aborted) throw new GeneratedTransitionIsolationError('create');
  const prefix = join(tmpdir(), 'ble-transition-');
  if (/[,=\r\n]/.test(prefix)) throw new GeneratedTransitionIsolationError('create');
  const root = await mkdtemp(prefix).catch(() => {
    throw new GeneratedTransitionIsolationError('create');
  });
  const stage = join(root, 'input');
  const name = `ble-transition-${randomUUID()}`;
  // No shell, inherited environment, Docker configuration, context or endpoint override.
  const env = { PATH: '/usr/bin:/bin', HOME: root, DOCKER_CONFIG: root };
  const control = (args: string[], timeout = startupMs) =>
    promisify(execFile)(docker, [...endpoint, ...args], {
      env,
      timeout,
      killSignal: 'SIGKILL',
      maxBuffer: 16 * 1024,
    });
  let created = false;
  let phase: IsolationPhase = 'create';
  try {
    await mkdir(stage, { mode: 0o755 });
    if ((await stageVenueParsing(stage)) !== (helperHash ?? venueParsingClosureHash()))
      throw new GeneratedTransitionIsolationError('create');
    await copyFile(worker, join(stage, 'worker.mjs'));
    await chmod(join(stage, 'worker.mjs'), 0o444);
    // The staged ESM worker imports this before dropping filesystem read permission.
    await copyFile(
      new URL('./venue-response-limit.js', worker),
      join(stage, 'venue-response-limit.js'),
    );
    await chmod(join(stage, 'venue-response-limit.js'), 0o444);
    await chmod(stage, 0o755);
    if (signal.aborted) throw new GeneratedTransitionIsolationError('create');
    const launch = await control([
      'create',
      '--name',
      name,
      '--pull=never',
      '--platform=linux/amd64',
      '--interactive',
      '--network=none',
      '--read-only',
      '--user=65534:65534',
      '--cap-drop=ALL',
      '--security-opt=no-new-privileges=true',
      '--log-driver=none',
      '--ipc=none',
      '--memory=256m',
      '--memory-swap=256m',
      '--cpus=1',
      '--pids-limit=32',
      '--ulimit=cpu=8:8',
      '--ulimit=fsize=0:0',
      '--ulimit=nofile=64:64',
      '--ulimit=core=0:0',
      '--mount',
      `type=bind,source=${stage},target=/input,readonly`,
      '--workdir=/input',
      '--env=HOME=/nonexistent',
      '--env=TZ=UTC',
      '--entrypoint=/usr/local/bin/node',
      HOSTED_TRANSITION_IMAGE,
      '--permission',
      '--allow-fs-read=/input',
      '--disable-proto=throw',
      '--disallow-code-generation-from-strings',
      '--max-old-space-size=96',
      '/input/worker.mjs',
      pins.isolateNode,
    ]);
    created = true;
    // Docker can warn rather than error if a kernel resource controller is unavailable.
    if (launch.stderr || signal.aborted) throw new GeneratedTransitionIsolationError('create');
    phase = 'start';
    const child = spawn(docker, [...endpoint, 'start', '--attach', '--interactive', name], {
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    // Once the CLI is running, container boot and module load share the ready exchange.
    child.once('spawn', () => {
      phase = 'ready';
    });
    let pending: { resolve: (frame: unknown) => void; reject: (error: Error) => void } | undefined;
    let failure: GeneratedTransitionIsolationError | undefined;
    let ending = false,
      stderrBytes = 0,
      length = 0;
    const chunks: Buffer[] = [];
    const fail = () => {
      failure ??= new GeneratedTransitionIsolationError(phase);
      pending?.reject(failure);
      pending = undefined;
      child.kill('SIGKILL');
    };
    const closed = new Promise<boolean>((resolve) => {
      child.on('error', fail);
      child.on('close', (code) => {
        if (!ending || code !== 0 || pending || length) fail();
        resolve(!failure);
      });
    });
    child.stdin.on('error', fail);
    child.stderr.on('data', (data: Buffer) => {
      if ((stderrBytes += data.length) > 16 * 1024) fail();
    });
    child.stdout.on('data', (data: Buffer) => {
      if (failure) return;
      const end = data.indexOf(10);
      if (
        !pending ||
        (length += data.length) > outputBytes ||
        (end >= 0 && end !== data.length - 1)
      )
        return fail();
      chunks.push(data);
      if (end < 0) return;
      let value: unknown;
      try {
        value = JSON.parse(
          new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, length - 1)),
        );
      } catch {
        return fail();
      }
      const request = pending;
      pending = undefined;
      chunks.length = length = 0;
      request.resolve(value);
    });
    const exchange = async (value: unknown, timeout = frameMs) => {
      if (failure) throw failure;
      if (signal.aborted || pending) throw new GeneratedTransitionIsolationError(phase);
      // Node readline in the isolate also splits literal Unicode line separators.
      const frame =
        JSON.stringify(value)
          .replace(/\u2028/g, '\\u2028')
          .replace(/\u2029/g, '\\u2029') + '\n';
      if (Buffer.byteLength(frame) > inputBytes) throw new GeneratedTransitionIsolationError(phase);
      const timer = setTimeout(fail, timeout);
      try {
        return await new Promise<unknown>((resolve, reject) => {
          pending = { resolve, reject };
          child.stdin.write(frame);
        });
      } finally {
        clearTimeout(timer);
      }
    };
    signal.addEventListener('abort', fail, { once: true });
    try {
      const ready = await exchange(code, startupMs);
      if (JSON.stringify(ready) !== '{"ready":true}')
        throw new GeneratedTransitionIsolationError('ready');
      phase = 'frame';
      let protocolFailed = false;
      const result = await run(async (input) => {
        let reply: unknown;
        try {
          reply = await exchange(input);
          if (
            !reply ||
            typeof reply !== 'object' ||
            Object.keys(reply).length !== 1 ||
            !('value' in reply || ('error' in reply && typeof reply.error === 'string'))
          )
            throw new GeneratedTransitionIsolationError('frame');
        } catch {
          protocolFailed = true;
          throw new GeneratedTransitionIsolationError('frame');
        }
        if ('value' in reply) return reply.value;
        // Candidate-level rejection is distinct from failure to run the boundary.
        throw Error((reply as { error: string }).error);
      });
      if (protocolFailed || failure || signal.aborted)
        throw new GeneratedTransitionIsolationError('frame');
      phase = 'close';
      ending = true;
      if (JSON.stringify(await exchange(null)) !== '{"closed":true}')
        throw new GeneratedTransitionIsolationError('close');
      child.stdin.end();
      const timer = setTimeout(fail, frameMs);
      try {
        if (!(await closed)) throw new GeneratedTransitionIsolationError('close');
      } finally {
        clearTimeout(timer);
      }
      return result;
    } finally {
      signal.removeEventListener('abort', fail);
      child.kill('SIGKILL');
      await closed;
    }
  } catch (error) {
    // Do not relay Docker stderr, stage paths, or child-controlled text.
    if (error instanceof GeneratedTransitionIsolationError) throw error;
    if (!created || phase === 'start' || signal.aborted)
      throw new GeneratedTransitionIsolationError(phase);
    throw error;
  } finally {
    try {
      // Remove by host-owned name even when Docker create timed out before returning.
      await control(['rm', '--force', name], frameMs).catch(() => {
        if (created) throw new GeneratedTransitionIsolationError('close');
      });
    } finally {
      await rm(root, { recursive: true, force: true }).catch(() => {
        throw new GeneratedTransitionIsolationError('close');
      });
    }
  }
}
