import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SourceTransport, SourceError, type SourceOptions } from '../src/sources/transport.js';
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});
async function setup(extra: Partial<SourceOptions> = {}) {
  const root = await mkdtemp(join(tmpdir(), 'source-tests-'));
  roots.push(root);
  return {
    root,
    transport: new SourceTransport({
      runId: 'run:test',
      allowedHosts: ['venue.test', 'calendar.test'],
      captureRoot: root,
      fetch: async () => new Response('hello'),
      ...extra,
    }),
  };
}
const code = (value: string) => expect.objectContaining({ code: value });
describe('bounded offline source transport', () => {
  it('preserves identity queries and content-addresses captures with separate run provenance', async () => {
    const seen: string[] = [];
    const { root, transport } = await setup({
      fetch: async (input) => {
        seen.push(String(input));
        return new Response('same', {
          headers: { 'set-cookie': 'secret', 'content-type': 'text/html' },
        });
      },
    });
    const first = await transport.get('https://venue.test/events?id=17&month=2026-11#top');
    const second = await transport.get('https://venue.test/events?id=18');
    expect(seen).toEqual([
      'https://venue.test/events?id=17&month=2026-11',
      'https://venue.test/events?id=18',
    ]);
    expect(first.capture.sha256).toBe(second.capture.sha256);
    expect(await readdir(join(root, 'sha256'))).toHaveLength(1);
    expect(await readFile(first.capture.bodyPath, 'utf8')).toBe('same');
    const metadata = await readFile(first.capture.provenancePath, 'utf8');
    expect(metadata).toContain('id=17');
    expect(metadata).not.toContain('secret');
    const fresh = new SourceTransport({
      runId: 'run:next',
      allowedHosts: ['venue.test'],
      captureRoot: root,
      fetch: async () => new Response('same'),
    });
    expect((await fresh.get('https://venue.test/events?id=17')).capture.provenancePath).toContain(
      '/runs/next/',
    );
  });
  it('retains only pagination proof headers in captures and returned results', async () => {
    const { transport } = await setup({
      fetch: async () =>
        new Response('[]', {
          headers: {
            'x-wp-total': '100',
            'x-wp-totalpages': '2',
            link: '<https://venue.test/events?page=2>; rel="next"',
            'set-cookie': 'do-not-capture',
            authorization: 'do-not-capture',
          },
        }),
    });
    const result = await transport.get('https://venue.test/events');
    expect(result.safePaginationHeaders).toEqual({
      'x-wp-total': '100',
      'x-wp-totalpages': '2',
      link: '<https://venue.test/events?page=2>; rel="next"',
    });
    const metadata = await readFile(result.capture.provenancePath, 'utf8');
    expect(JSON.parse(metadata).safePaginationHeaders).toEqual(result.safePaginationHeaders);
    expect(metadata).not.toContain('do-not-capture');
  });
  it('drops credential-bearing pagination links before serializing provenance', async () => {
    const { transport } = await setup({
      fetch: async () =>
        new Response('[]', {
          headers: { link: '<https://venue.test/events?accessToken=do-not-capture>; rel="next"' },
        }),
    });
    const result = await transport.get('https://venue.test/events');
    expect(result.safePaginationHeaders).toEqual({});
    expect(await readFile(result.capture.provenancePath, 'utf8')).not.toContain('do-not-capture');
  });
  it('refuses corrupt pre-existing content and deduplicates concurrent captures', async () => {
    const { transport } = await setup();
    const [first, second] = await Promise.all([
      transport.get('https://venue.test/1'),
      transport.get('https://venue.test/2'),
    ]);
    expect(first.capture.bodyPath).toBe(second.capture.bodyPath);
    expect(first.capture.provenancePath).not.toBe(second.capture.provenancePath);
    await writeFile(first.capture.bodyPath, 'truncated');
    await expect(transport.get('https://venue.test/3')).rejects.toEqual(code('capture'));
  });
  it('rejects invalid configuration and canonical run identifiers safely', async () => {
    const { root } = await setup();
    const dotted = new SourceTransport({
      runId: 'run:fixture.1',
      captureRoot: root,
      allowedHosts: ['venue.test'],
      fetch: async () => new Response('ok'),
    });
    expect((await dotted.get('https://venue.test/')).capture.provenancePath).toContain(
      '/runs/fixture.1/',
    );
    for (const overrides of [
      { runId: '../bad' },
      { runId: 'run:_x' },
      { now: () => NaN },
      { allowedHosts: ['user@venue.test'] },
      { globalConcurrency: 0 },
    ]) {
      expect(
        () =>
          new SourceTransport({
            runId: 'run:test',
            captureRoot: root,
            allowedHosts: ['venue.test'],
            ...overrides,
          }),
      ).toThrow();
    }
  });
  it('reports queued deadline expiry as timeout and releases the queue', async () => {
    const { transport } = await setup({
      perHostConcurrency: 1,
      requestTimeoutMs: 10,
      fetch: async () => await new Promise<Response>(() => {}),
    });
    await Promise.all(
      [1, 2].map(async (id) => {
        await expect(transport.get(`https://venue.test/${id}`)).rejects.toEqual(code('timeout'));
      }),
    );
  });
  it('backs off twice and honors numeric and date Retry-After', async () => {
    let now = Date.parse('2026-10-18T12:00:00Z');
    let calls = 0;
    const sleeps: number[] = [];
    const { transport } = await setup({
      now: () => now,
      sleep: async (ms) => {
        sleeps.push(ms);
        now += ms;
      },
      fetch: async () => {
        calls++;
        return calls < 3
          ? new Response('', {
              status: 429,
              headers: { 'retry-after': calls === 1 ? '1' : new Date(now + 2000).toUTCString() },
            })
          : new Response('ok');
      },
    });
    expect((await transport.get('https://venue.test/')).attempts).toBe(3);
    expect(sleeps).toEqual([1000, 2000]);
  });
  it('caps transient/network attempts and never retries permanent HTTP failures', async () => {
    for (const status of [503, 403]) {
      let calls = 0;
      const { transport } = await setup({
        sleep: async () => {},
        fetch: async () => {
          calls++;
          return new Response('', { status });
        },
      });
      await expect(transport.get('https://venue.test/')).rejects.toEqual(code('http'));
      expect(calls).toBe(status === 503 ? 3 : 1);
    }
    let calls = 0;
    const { transport } = await setup({
      sleep: async () => {},
      fetch: async () => {
        calls++;
        throw new Error('credential secret');
      },
    });
    await expect(transport.get('https://venue.test/')).rejects.toThrow(
      'Source request failed after three attempts',
    );
    expect(calls).toBe(3);
  });
  it('retains terminal HTTP diagnostics without treating them as successful coverage', async () => {
    for (const status of [403, 503]) {
      let calls = 0;
      const { root, transport } = await setup({
        sleep: async () => {},
        fetch: async () => {
          calls++;
          return new Response('blocked diagnostic', { status });
        },
      });
      let failure: SourceError | undefined;
      try {
        await transport.get('https://venue.test/');
      } catch (error) {
        expect(error).toBeInstanceOf(SourceError);
        failure = error as SourceError;
      }
      expect(failure?.code).toBe('http');
      expect(failure?.status).toBe(status);
      expect(failure?.capture).toBeDefined();
      expect(await readFile(failure!.capture!.bodyPath, 'utf8')).toBe('blocked diagnostic');
      expect(await readdir(join(root, 'runs', 'test'))).toHaveLength(1);
      expect(JSON.stringify(failure)).not.toContain('blocked diagnostic');
      expect(calls).toBe(status === 403 ? 1 : 3);
    }
  });
  it('refuses retry delays beyond the shared deadline and preserves the observed access status', async () => {
    let calls = 0;
    const { transport } = await setup({
      requestTimeoutMs: 1000,
      fetch: async () => {
        calls++;
        return new Response('', { status: 429, headers: { 'retry-after': '99999' } });
      },
    });
    await expect(transport.get('https://venue.test/')).rejects.toMatchObject({
      code: 'timeout',
      status: 429,
    });
    expect(calls).toBe(1);
  });
  it('checks host allowlist on redirects and rejects credentials before dispatch', async () => {
    let calls = 0;
    const { transport } = await setup({
      fetch: async () => {
        calls++;
        return new Response('', { status: 302, headers: { location: 'https://evil.test/' } });
      },
    });
    await expect(transport.get('https://venue.test/')).rejects.toEqual(code('policy'));
    expect(calls).toBe(1);
    for (const url of [
      'https://user:password@venue.test/',
      'https://venue.test/?api_key=secret',
      'file:///etc/passwd',
    ]) {
      await expect(transport.get(url)).rejects.toEqual(code('policy'));
    }
    expect(calls).toBe(1);
  });
  it('does not retry a malformed redirect location', async () => {
    let calls = 0;
    const { transport } = await setup({
      fetch: async () => {
        calls++;
        return new Response('', { status: 302, headers: { location: 'http://[' } });
      },
    });
    await expect(transport.get('https://venue.test/')).rejects.toEqual(code('policy'));
    expect(calls).toBe(1);
  });
  it('enforces source hosts within a broader run allowlist and counts wire retries against source budgets', async () => {
    let calls = 0;
    const { transport } = await setup({
      fetch: async () => {
        calls++;
        return new Response('', { status: 302, headers: { location: 'https://calendar.test/' } });
      },
    });
    const budget = {
      remainingRequests: 3,
      deadline: Date.now() + 1000,
      allowedHosts: ['venue.test'],
    };
    await expect(transport.get('https://venue.test/', undefined, budget)).rejects.toEqual(
      code('policy'),
    );
    expect(calls).toBe(1);
    expect(budget.remainingRequests).toBe(2);
  });
  it('caps redirect loops and total run requests independently', async () => {
    const { transport } = await setup({
      maxRedirects: 2,
      fetch: async () => new Response('', { status: 302, headers: { location: '/again?id=1' } }),
    });
    await expect(transport.get('https://venue.test/')).rejects.toEqual(code('limit'));
    const limited = await setup({ maxRequests: 1 });
    await limited.transport.get('https://venue.test/');
    await expect(limited.transport.get('https://venue.test/')).rejects.toEqual(code('limit'));
  });
  it('cancels streaming bodies at the byte cap without retaining truncated evidence', async () => {
    let cancelled = false;
    const { root, transport } = await setup({
      maxBytes: 3,
      fetch: async () =>
        new Response(
          new ReadableStream({
            pull(c) {
              c.enqueue(new Uint8Array(4));
            },
            cancel() {
              cancelled = true;
            },
          }),
        ),
    });
    await expect(transport.get('https://venue.test/')).rejects.toEqual(code('limit'));
    expect(cancelled).toBe(true);
    expect(await readdir(root)).toEqual([]);
  });
  it('aborts a stalled fetch and body, with no capture', async () => {
    let signal: AbortSignal | undefined;
    const { transport } = await setup({
      requestTimeoutMs: 10,
      fetch: async (_url, init) => {
        signal = init?.signal ?? undefined;
        return await new Promise<Response>(() => {});
      },
    });
    await expect(transport.get('https://venue.test/')).rejects.toEqual(code('timeout'));
    expect(signal?.aborted).toBe(true);
    let cancelled = false;
    const body = await setup({
      requestTimeoutMs: 10,
      fetch: async () =>
        new Response(
          new ReadableStream({
            cancel() {
              cancelled = true;
            },
          }),
        ),
    });
    await expect(body.transport.get('https://venue.test/')).rejects.toEqual(code('timeout'));
    expect(cancelled).toBe(true);
  });
  it('propagates caller cancellation and expires a run before new requests', async () => {
    const controller = new AbortController();
    controller.abort();
    const { transport } = await setup();
    await expect(transport.get('https://venue.test/', controller.signal)).rejects.toEqual(
      code('aborted'),
    );
    let now = 0;
    const run = await setup({ runTimeoutMs: 5, now: () => now });
    now = 6;
    await expect(run.transport.get('https://venue.test/')).rejects.toEqual(code('timeout'));
  });
  it('enforces global and per-host slots and releases them after failures', async () => {
    const gates: (() => void)[] = [];
    let active = 0;
    let peak = 0;
    const hosts = new Map<string, number>();
    let hostPeak = 0;
    const { transport } = await setup({
      globalConcurrency: 2,
      perHostConcurrency: 1,
      fetch: async (input) => {
        const host = new URL(String(input)).host;
        active++;
        peak = Math.max(peak, active);
        hosts.set(host, (hosts.get(host) ?? 0) + 1);
        hostPeak = Math.max(hostPeak, hosts.get(host)!);
        await new Promise<void>((resolve) => gates.push(resolve));
        active--;
        hosts.set(host, hosts.get(host)! - 1);
        return new Response('ok');
      },
    });
    const pending = ['https://venue.test/1', 'https://venue.test/2', 'https://calendar.test/1'].map(
      (url) => transport.get(url),
    );
    await vi.waitFor(() => expect(gates).toHaveLength(2));
    gates.splice(0).forEach((resolve) => resolve());
    await vi.waitFor(() => expect(gates).toHaveLength(1));
    gates.splice(0).forEach((resolve) => resolve());
    await Promise.all(pending);
    expect(peak).toBe(2);
    expect(hostPeak).toBe(1);
  });
});

describe('explicit source representation negotiation', () => {
  it('keeps existing defaults and records bounded HTML/JSON choices in original capture provenance', async () => {
    const headers: string[] = [];
    const { transport } = await setup({
      fetch: async (_input, options) => {
        const accept = new Headers(options?.headers).get('accept')!;
        headers.push(accept);
        return new Response(accept === 'text/html' ? '<main>full HTML</main>' : 'representation', {
          headers: { 'content-type': accept === 'text/html' ? 'text/html' : 'application/json' },
        });
      },
    });
    const original = await transport.get('https://venue.test/');
    const html = await transport.get('https://venue.test/', undefined, undefined, 'html');
    const api = await transport.get('https://venue.test/api', undefined, undefined, 'json');
    expect(headers).toEqual([
      'application/json,text/html,text/plain;q=0.9',
      'text/html',
      'application/json',
    ]);
    expect(Buffer.from(html.body).toString()).toBe('<main>full HTML</main>');
    for (const [response, accept] of [
      [original, headers[0]],
      [html, headers[1]],
      [api, headers[2]],
    ] as const) {
      const metadata = JSON.parse(await readFile(response.capture.provenancePath, 'utf8'));
      expect(metadata.requestAccept).toBe(accept);
    }
  });
  it('rejects unsupported formats and header objects before source I/O', async () => {
    const fetch = vi.fn(async () => new Response('unused'));
    const { transport } = await setup({ fetch });
    for (const invalid of [
      '*/*',
      'text/html',
      '',
      null,
      { accept: 'text/html', authorization: 'secret' },
    ]) {
      await expect(
        transport.get('https://venue.test/', undefined, undefined, invalid as never),
      ).rejects.toEqual(code('policy'));
    }
    expect(fetch).not.toHaveBeenCalled();
  });
  it('preserves one mutable budget across choices and redirect hops, without forwarding credentials', async () => {
    const seen: { url: string; accept: string | null; credentials: string | undefined }[] = [];
    const { transport } = await setup({
      fetch: async (input, options) => {
        seen.push({
          url: String(input),
          accept: new Headers(options?.headers).get('accept'),
          credentials: options?.credentials,
        });
        return String(input).endsWith('/redirect')
          ? new Response('', { status: 302, headers: { location: '/target' } })
          : new Response('ok');
      },
    });
    const budget = {
      remainingRequests: 3,
      deadline: Date.now() + 60_000,
      allowedHosts: ['venue.test'],
    };
    await transport.get('https://venue.test/redirect', undefined, budget, 'html');
    expect(budget.remainingRequests).toBe(1);
    await transport.get('https://venue.test/api', undefined, budget, 'json');
    expect(budget.remainingRequests).toBe(0);
    await expect(
      transport.get('https://venue.test/again', undefined, budget, 'html'),
    ).rejects.toEqual(code('limit'));
    expect(seen.map((s) => s.accept)).toEqual(['text/html', 'text/html', 'application/json']);
    expect(seen.every((s) => s.credentials === 'omit')).toBe(true);
  });
});
