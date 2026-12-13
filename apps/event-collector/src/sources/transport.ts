import { createHash, randomUUID } from 'node:crypto';
import { mkdir, writeFile, readFile, link, unlink } from 'node:fs/promises';
import { resolve, join } from 'node:path';

export class SourceError extends Error {
  constructor(
    readonly code: 'policy' | 'limit' | 'timeout' | 'aborted' | 'network' | 'http' | 'capture',
    message: string,
    readonly status?: number,
    readonly capture?: Capture,
  ) {
    super(message);
  }
}
export interface Capture {
  sha256: string;
  bodyPath: string;
  provenancePath: string;
}
export interface SourceResult {
  url: string;
  status: number;
  contentType: string | null;
  body: Uint8Array;
  attempts: number;
  capture: Capture;
  readonly capturedAt?: string;
  safePaginationHeaders?: Readonly<
    Partial<Record<'x-wp-total' | 'x-wp-totalpages' | 'link', string>>
  >;
}
/** Only a response representation may vary per request; arbitrary headers are not accepted. */
export type SourceRepresentation = 'html' | 'json';
export interface SourceBudget {
  remainingRequests: number;
  deadline: number;
  allowedHosts?: readonly string[];
  sourceId?: string;
  allowsUrl?: (url: URL, requested: URL) => boolean;
}
/** A caller-owned tally stays empty until the native transport receives HTTP headers. */
export interface RedirectCounts {
  redirectHops: number;
  changedFinalUrls: number;
}
export interface SourceOptions {
  runId: string;
  allowedHosts: readonly string[];
  captureRoot?: string;
  globalConcurrency?: number;
  perHostConcurrency?: number;
  maxRequests?: number;
  maxBytes?: number;
  maxRedirects?: number;
  requestTimeoutMs?: number;
  runTimeoutMs?: number;
  fetch?: typeof fetch;
  /** Offline replay only: the validated sidecar time for the matched response. */
  recordedCaptureTime?: (response: Response) => string;
  now?: () => number;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}
const positive = (n: number) => Number.isSafeInteger(n) && n > 0;
const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolveSleep, reject) => {
    const abort = () => {
      clearTimeout(timer);
      reject(new SourceError('aborted', 'Request cancelled'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolveSleep();
    }, ms);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
  });
const retryStatuses = new Set([408, 429, 500, 502, 503, 504]);
const redirects = new Set([301, 302, 303, 307, 308]);
export const isRedirectStatus = (status: number) => redirects.has(status);

/** A fresh instance owns one run. No persistent queue or cross-run URL deduplication. */
export class SourceTransport {
  private readonly now: () => number;
  private readonly deadline: number;
  private readonly limits;
  private active = 0;
  private requests = 0;
  private hosts = new Map<string, number>();
  private waiters = new Set<() => void>();
  constructor(private readonly options: SourceOptions) {
    if (!/^run:[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(options.runId))
      throw new SourceError('policy', 'Invalid run identifier');
    this.now = options.now ?? Date.now;
    this.limits = {
      global: options.globalConcurrency ?? 4,
      host: options.perHostConcurrency ?? 2,
      requests: options.maxRequests ?? 1000,
      bytes: options.maxBytes ?? 5_000_000,
      redirects: options.maxRedirects ?? 5,
      requestMs: options.requestTimeoutMs ?? 30_000,
      runMs: options.runTimeoutMs ?? 300_000,
    };
    if (!Object.values(this.limits).every(positive))
      throw new SourceError('policy', 'Limits must be positive safe integers');
    const started = this.now();
    if (
      !Number.isFinite(started) ||
      !options.allowedHosts.length ||
      options.allowedHosts.some((host) => {
        try {
          return new URL(`https://${host}`).host !== host || /[/?#@]/.test(host);
        } catch {
          return true;
        }
      })
    )
      throw new SourceError('policy', 'Invalid clock or allowed hosts');
    this.deadline = started + this.limits.runMs;
  }
  private url(input: string): URL {
    let url: URL;
    try {
      url = new URL(input);
    } catch {
      throw new SourceError('policy', 'Invalid source URL');
    }
    if (
      !['http:', 'https:'].includes(url.protocol) ||
      url.username ||
      url.password ||
      !this.options.allowedHosts.includes(url.host)
    ) {
      throw new SourceError('policy', 'Source host or credentials rejected');
    }
    // Secret-bearing URLs cannot safely become provenance. Identity parameters stay intact.
    if (
      [...url.searchParams.keys()].some((key) =>
        /^(access_token|token|api[_-]?key|authorization|password|secret|signature)$/i.test(key),
      )
    ) {
      throw new SourceError('policy', 'Credential query parameters rejected');
    }
    url.hash = '';
    return url;
  }
  private async acquire(host: string, signal: AbortSignal): Promise<() => void> {
    while (this.active >= this.limits.global || (this.hosts.get(host) ?? 0) >= this.limits.host) {
      await new Promise<void>((wake, reject) => {
        const done = () => {
          this.waiters.delete(done);
          signal.removeEventListener('abort', abort);
          wake();
        };
        const abort = () => {
          this.waiters.delete(done);
          reject(new SourceError('aborted', 'Request cancelled'));
        };
        this.waiters.add(done);
        signal.addEventListener('abort', abort, { once: true });
        if (signal.aborted) abort();
      });
    }
    if (signal.aborted) throw new SourceError('aborted', 'Request cancelled');
    this.active++;
    this.hosts.set(host, (this.hosts.get(host) ?? 0) + 1);
    return () => {
      this.active--;
      this.hosts.set(host, (this.hosts.get(host) ?? 1) - 1);
      for (const wake of [...this.waiters]) wake();
    };
  }
  async get(
    input: string,
    callerSignal?: AbortSignal,
    budget?: SourceBudget,
    representation?: SourceRepresentation,
    redirectCounts?: Partial<RedirectCounts>,
  ): Promise<SourceResult> {
    if (representation !== undefined && representation !== 'html' && representation !== 'json')
      throw new SourceError('policy', 'Unsupported source representation');
    const requestAccept =
      representation === 'html'
        ? 'text/html'
        : representation === 'json'
          ? 'application/json'
          : 'application/json,text/html,text/plain;q=0.9';
    const original = this.url(input);
    const remaining = Math.min(
      this.limits.requestMs,
      this.deadline - this.now(),
      (budget?.deadline ?? Infinity) - this.now(),
    );
    if (remaining <= 0) throw new SourceError('timeout', 'Run deadline exceeded');
    const controller = new AbortController();
    const abort = () => controller.abort();
    callerSignal?.addEventListener('abort', abort, { once: true });
    if (callerSignal?.aborted) controller.abort();
    const timer = setTimeout(abort, remaining);
    const signal = controller.signal;
    const end = this.now() + remaining;
    const check = () => {
      if (signal.aborted || this.now() >= end)
        throw new SourceError(
          callerSignal?.aborted ? 'aborted' : 'timeout',
          'Request deadline or cancellation',
        );
    };
    // Race injected transports/body streams too: an uncooperative implementation must not hang a run.
    const bounded = async <T>(operation: Promise<T>): Promise<T> => {
      check();
      let onAbort: () => void = () => {};
      try {
        return await Promise.race([
          operation,
          new Promise<never>((_, reject) => {
            onAbort = () =>
              reject(
                new SourceError(
                  callerSignal?.aborted ? 'aborted' : 'timeout',
                  'Request deadline or cancellation',
                ),
              );
            signal.addEventListener('abort', onAbort, { once: true });
            if (signal.aborted) onAbort();
          }),
        ]);
      } finally {
        signal.removeEventListener('abort', onAbort);
      }
    };
    let attempts = 0;
    try {
      for (let retry = 0; retry <= 2; retry++) {
        let url = original;
        let response: Response | undefined;
        let release: (() => void) | undefined;
        let delay = 250 * 2 ** retry;
        try {
          for (let hops = 0; ; hops++) {
            check();
            if (budget?.allowedHosts && (!budget.allowedHosts.includes(url.hostname) || url.port))
              throw new SourceError('policy', 'Redirect outside source hosts');
            if (budget?.allowsUrl?.(url, original) === false)
              throw new SourceError('policy', 'Request outside source routes');
            try {
              release = await this.acquire(url.host, signal);
            } catch (error) {
              check();
              throw error;
            }
            check();
            if (this.requests >= this.limits.requests)
              throw new SourceError('limit', 'Run request cap exceeded');
            if (budget) {
              if (budget.remainingRequests <= 0)
                throw new SourceError('limit', 'Source request cap exceeded');
              budget.remainingRequests--;
            }
            this.requests++;
            attempts++;
            response = await bounded(
              (this.options.fetch ?? globalThis.fetch)(url.href, {
                redirect: 'manual',
                signal,
                credentials: 'omit',
                headers: { accept: requestAccept },
              }),
            );
            const redirect = isRedirectStatus(response.status);
            if (redirectCounts) {
              redirectCounts.redirectHops = (redirectCounts.redirectHops ?? 0) + Number(redirect);
              redirectCounts.changedFinalUrls ??= 0;
            }
            if (!redirect) break;
            void response.body?.cancel().catch(() => {});
            if (hops >= this.limits.redirects)
              throw new SourceError('limit', 'Redirect cap exceeded');
            const location = response.headers.get('location');
            if (!location) throw new SourceError('policy', 'Redirect missing location');
            try {
              url = this.url(new URL(location, url).href);
            } catch {
              throw new SourceError('policy', 'Invalid or disallowed redirect location');
            }
            release();
            release = undefined;
          }
          if (retryStatuses.has(response.status) && retry < 2) {
            const header = response.headers.get('retry-after');
            if (header) {
              const seconds = /^\d+(\.\d+)?$/.test(header)
                ? Number(header) * 1000
                : Date.parse(header) - this.now();
              if (Number.isFinite(seconds)) delay = Math.max(delay, seconds);
            }
            void response.body?.cancel().catch(() => {});
          } else {
            const reader = response.body?.getReader();
            const chunks: Uint8Array[] = [];
            let size = 0;
            try {
              if (reader)
                for (;;) {
                  const chunk = await bounded(reader.read());
                  check();
                  if (chunk.done) break;
                  size += chunk.value.byteLength;
                  if (size > this.limits.bytes)
                    throw new SourceError('limit', 'Source body byte cap exceeded');
                  chunks.push(chunk.value);
                }
            } finally {
              if (reader) {
                void reader.cancel().catch(() => {});
              }
            }
            const body = new Uint8Array(Buffer.concat(chunks));
            const contentType = response.headers.get('content-type');
            check();
            if (redirectCounts && original.href !== url.href)
              redirectCounts.changedFinalUrls = (redirectCounts.changedFinalUrls ?? 0) + 1;
            const safePaginationHeaders: NonNullable<SourceResult['safePaginationHeaders']> =
              Object.fromEntries(
                ['x-wp-total', 'x-wp-totalpages', 'link'].flatMap((name) => {
                  const value = response!.headers.get(name);
                  if (value === null || value.length > 16_384) return [];
                  if (name !== 'link') return /^\d+$/.test(value) ? [[name, value]] : [];
                  // A pagination link may carry identity queries, but credentials must never enter default provenance.
                  const targets = [...value.matchAll(/<([^>]+)>/g)].map((match) => match[1]!);
                  if (
                    !targets.length ||
                    targets.some((target) => {
                      try {
                        const linked = new URL(target);
                        return (
                          !['http:', 'https:'].includes(linked.protocol) ||
                          !!linked.username ||
                          !!linked.password ||
                          [...linked.searchParams.keys()].some((key) =>
                            /token|secret|password|signature|api.?key|authorization|cookie/i.test(
                              key,
                            ),
                          )
                        );
                      } catch {
                        return true;
                      }
                    })
                  )
                    return [];
                  return [[name, value]];
                }),
              );
            const capturedAt = this.options.recordedCaptureTime
              ? this.options.recordedCaptureTime(response)
              : new Date(this.now()).toISOString();
            const capture = await this.capture(body, {
              requestedUrl: original.href,
              finalUrl: url.href,
              requestAccept,
              status: response.status,
              contentType,
              attempts,
              safePaginationHeaders,
              capturedAt,
            });
            if (!response.ok)
              throw new SourceError(
                'http',
                `Source HTTP status ${response.status}`,
                response.status,
                capture,
              );
            return {
              url: url.href,
              status: response.status,
              contentType,
              body,
              attempts,
              capture,
              capturedAt,
              safePaginationHeaders,
            };
          }
        } catch (error) {
          if (error instanceof SourceError) throw error;
          check();
          if (retry === 2)
            throw new SourceError('network', 'Source request failed after three attempts');
        } finally {
          release?.();
        }
        check();
        if (delay >= end - this.now()) {
          const status =
            response && retryStatuses.has(response.status) ? response.status : undefined;
          throw new SourceError('timeout', 'Retry-After exceeds request deadline', status);
        }
        await bounded((this.options.sleep ?? sleep)(delay, signal));
        check();
      }
      throw new SourceError('network', 'Source request failed');
    } finally {
      clearTimeout(timer);
      callerSignal?.removeEventListener('abort', abort);
    }
  }
  private async capture(body: Uint8Array, provenance: object): Promise<Capture> {
    const root = resolve(this.options.captureRoot ?? '.local/event-collector/captures');
    const sha256 = createHash('sha256').update(body).digest('hex');
    const bodyPath = join(root, 'sha256', sha256);
    const directory = join(root, 'runs', this.options.runId.slice(4));
    const provenancePath = join(directory, `${randomUUID()}.json`);
    try {
      await mkdir(join(root, 'sha256'), { recursive: true, mode: 0o700 });
      await mkdir(directory, { recursive: true, mode: 0o700 });
      const temporary = join(root, 'sha256', `.${randomUUID()}.tmp`);
      try {
        await writeFile(temporary, body, { flag: 'wx', mode: 0o600 });
        try {
          await link(temporary, bodyPath);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
          const existing = await readFile(bodyPath);
          if (createHash('sha256').update(existing).digest('hex') !== sha256)
            throw new Error('Corrupt existing capture');
        }
      } finally {
        await unlink(temporary).catch(() => {});
      }
      await writeFile(
        provenancePath,
        JSON.stringify(
          {
            ...provenance,
            sourceRuntime: { maxRequests: this.limits.requests, runTimeoutMs: this.limits.runMs },
            runId: this.options.runId,
            sha256,
            bytes: body.byteLength,
          },
          null,
          2,
        ),
        { flag: 'wx', mode: 0o600 },
      );
      return { sha256, bodyPath, provenancePath };
    } catch {
      throw new SourceError('capture', 'Unable to retain source evidence');
    }
  }
}
