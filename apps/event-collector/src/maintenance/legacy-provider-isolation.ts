import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import {
  dockerCreateArguments,
  safeContainerInspection,
  HOSTED_LEGACY_REPLAY_IMAGE,
  ISOLATION_LIMITS,
} from './isolation.js';
import { LegacyBrokerError } from './legacy-provider-wire.js';

const profile = {
  schemaVersion: 1,
  dockerBinary: '/usr/bin/docker',
  socketPath: '/var/run/docker.sock',
  image: HOSTED_LEGACY_REPLAY_IMAGE,
  nodeVersion: '24.22.0',
  architecture: 'amd64',
} as const;
const endpoint = ['--host', `unix://${profile.socketPath}`];
const exec = promisify(execFile);

/** Reuse the parser sandbox policy and daemon inspection unchanged. Only attach is interactive.
 * Keeping this launcher outside the pinned generated closure avoids invalidating installations. */
export function createOfflineLegacyProviderIsolation() {
  let cleanupUnconfirmed = false;
  return async <T>(
    bundle: Uint8Array,
    signal: AbortSignal,
    exchange: (child: ChildProcessWithoutNullStreams) => Promise<T>,
  ): Promise<T> => {
    if (cleanupUnconfirmed) throw new LegacyBrokerError('cleanup-unconfirmed');
    if (
      process.platform !== 'linux' ||
      process.arch !== 'x64' ||
      !bundle.length ||
      bundle.length > 4 * 1024 * 1024
    )
      throw new LegacyBrokerError('isolation-unavailable');
    signal.throwIfAborted();
    const socket = await stat(profile.socketPath);
    if (!socket.isSocket() || socket.uid !== process.getuid?.())
      throw new LegacyBrokerError('isolation-unavailable');
    const root = await mkdtemp(join(tmpdir(), 'ble-legacy-provider-'));
    const stage = join(root, 'input'),
      cfg = join(root, 'docker-config');
    const name = `ble-parser-${randomUUID()}`;
    const env = { PATH: '/usr/bin:/bin', DOCKER_CONFIG: cfg, HOME: cfg };
    const control = (args: string[], activeSignal?: AbortSignal) =>
      exec(profile.dockerBinary, args, {
        env,
        timeout: 4000,
        maxBuffer: ISOLATION_LIMITS.outputBytes,
        killSignal: 'SIGKILL',
        ...(activeSignal && { signal: activeSignal }),
      });
    let creating = false;
    try {
      await mkdir(cfg, { mode: 0o700 });
      const image = await control(
        [...endpoint, 'image', 'inspect', '--format', '{{.Os}}/{{.Architecture}}', profile.image],
        signal,
      );
      if (image.stderr || image.stdout.trim() !== 'linux/amd64')
        throw new LegacyBrokerError('isolation-unavailable');
      await mkdir(stage, { mode: 0o755 });
      await writeFile(join(stage, 'runner.mjs'), "import './venue.cjs';\n", { mode: 0o444 });
      await writeFile(join(stage, 'venue.cjs'), bundle, { mode: 0o444 });
      const args = dockerCreateArguments(profile, name, stage);
      // Keep mounts, limits and entrypoint from the shared policy. Label this profile for cleanup audits.
      args.splice(endpoint.length + 1, 0, '--interactive', '--label=ble-legacy-provider');
      signal.throwIfAborted();
      creating = true;
      const created = await control(args);
      if (created.stderr) throw new LegacyBrokerError('isolation-unavailable');
      const inspected = await control([...endpoint, 'inspect', name], signal);
      if (inspected.stderr || !safeContainerInspection(JSON.parse(inspected.stdout), stage))
        throw new LegacyBrokerError('isolation-unavailable');
      signal.throwIfAborted();
      const child = spawn(
        profile.dockerBinary,
        [...endpoint, 'start', '--attach', '--interactive', name],
        {
          env,
          stdio: ['pipe', 'pipe', 'pipe'],
        },
      );
      const closed = new Promise<void>((resolve) => child.once('close', () => resolve()));
      try {
        return await exchange(child);
      } finally {
        child.kill('SIGKILL');
        await closed;
      }
    } finally {
      // Try removal even if create timed out before reporting success. Never return a result
      // if removal cannot be confirmed, and never start this runner again in that case.
      try {
        if (creating) await control([...endpoint, 'rm', '--force', name]);
      } catch {
        cleanupUnconfirmed = true;
      }
      await rm(root, { recursive: true, force: true }).catch(() => {
        cleanupUnconfirmed = true;
      });
      if (cleanupUnconfirmed) throw new LegacyBrokerError('cleanup-unconfirmed');
      signal.throwIfAborted();
    }
  };
}
