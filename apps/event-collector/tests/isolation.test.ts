import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  createParserIsolation,
  dockerCreateArguments,
  ISOLATION_IMAGE,
  IsolationConfigSchema,
  ParserRequestSchema,
  safeContainerInspection,
} from '../src/maintenance/isolation.js';
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const config = IsolationConfigSchema.parse({
  schemaVersion: 1,
  dockerBinary: '/usr/local/bin/docker',
  socketPath: '/synthetic-owned-socket',
  image: ISOLATION_IMAGE,
  nodeVersion: '24.22.0',
  architecture: 'arm64',
});
const request = () => ({
  schemaVersion: 1 as const,
  artifact: {
    language: 'javascript-module' as const,
    code: 'throw new Error("MUST NEVER IMPORT IN HOST")',
    sha256: hash('throw new Error("MUST NEVER IMPORT IN HOST")'),
  },
  fixtures: [{ id: 'fixture', body: 'public fixture', sha256: hash('public fixture') }],
});
describe('parser isolation preparation (not OS isolation proof)', () => {
  it('fails closed without a verified runtime and never imports the artifact', async () => {
    const runner = createParserIsolation();
    expect(await runner.verify()).toMatchObject({ verified: false, code: 'runtime-unconfigured' });
    expect(await runner.execute(request(), z.unknown())).toEqual({
      status: 'unavailable',
      code: 'verified-isolation-required',
    });
  });
  it('fails closed for an absent explicit socket before any candidate dispatch', async () => {
    const runner = createParserIsolation(config);
    expect(await runner.verify()).toMatchObject({ verified: false, code: 'socket-unavailable' });
    expect(await runner.execute(request(), z.unknown())).toMatchObject({ status: 'unavailable' });
  });
  it('requires exact digest and explicit runtime rather than ambient Docker context', () => {
    expect(IsolationConfigSchema.safeParse({ ...config, image: 'node:24' }).success).toBe(false);
    expect(
      IsolationConfigSchema.safeParse({
        ...config,
        dockerBinary: '/Applications/Docker.app/Contents/Resources/bin/docker',
      }).success,
    ).toBe(true);
    expect(
      IsolationConfigSchema.safeParse({ ...config, dockerBinary: '/tmp/docker' }).success,
    ).toBe(false);
  });
  it('binds bounded fixtures and code to their content hashes', () => {
    expect(ParserRequestSchema.safeParse(request()).success).toBe(true);
    expect(
      ParserRequestSchema.safeParse({
        ...request(),
        artifact: { ...request().artifact, code: 'changed' },
      }).success,
    ).toBe(false);
    expect(
      ParserRequestSchema.safeParse({
        ...request(),
        fixtures: [request().fixtures[0], request().fixtures[0]],
      }).success,
    ).toBe(false);
    expect(
      ParserRequestSchema.safeParse({
        ...request(),
        fixtures: [{ ...request().fixtures[0], id: '../escape' }],
      }).success,
    ).toBe(false);
  });
  it('uses fixed restricted container arguments and never enables pull or daemon mount', () => {
    const args = dockerCreateArguments(
      config,
      'ble-parser-00000000-0000-0000-0000-000000000000',
      '/tmp/fixture',
    );
    for (const flag of [
      '--pull=never',
      '--network=none',
      '--read-only',
      '--user=65534:65534',
      '--cap-drop=ALL',
      '--memory=268435456',
      '--pids-limit=32',
      '--log-driver=none',
      '--ulimit=fsize=65536:65536',
    ])
      expect(args).toContain(flag);
    expect(args).toContain('type=bind,source=/tmp/fixture,target=/input,readonly');
    expect(args.join(' ')).not.toContain('/var/run/docker.sock');
    expect(() => dockerCreateArguments(config, 'untrusted', '/tmp/fixture')).toThrow();
    expect(() =>
      dockerCreateArguments(
        config,
        'ble-parser-00000000-0000-0000-0000-000000000000',
        '/tmp/a,target=/host',
      ),
    ).toThrow();
  });
  it('rejects missing or weakened actual daemon inspection before starting code', () => {
    expect(safeContainerInspection([], '/tmp/fixture')).toBe(false);
    expect(safeContainerInspection([{ HostConfig: { NetworkMode: 'host' } }], '/tmp/fixture')).toBe(
      false,
    );
  });
});
