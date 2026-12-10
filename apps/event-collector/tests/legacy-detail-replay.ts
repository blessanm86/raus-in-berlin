import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { RunIdSchema, type ProviderAdapter } from '@raus-in-berlin/events';
import { expect, it } from 'vitest';
import { SourceError, type SourceTransport } from '../src/sources/transport.js';

export function legacyDetailReplay(
  fixture: URL,
  adapter: ProviderAdapter<{ clock: () => string; transport: Pick<SourceTransport, 'get'> }>,
  graph: () => Map<string, Uint8Array | string>,
  corrupt: (body: string) => string,
) {
  const { target, instant, from, to, code, systemic } = JSON.parse(
    readFileSync(fixture, 'utf8'),
  ) as {
    target: string;
    instant: string;
    from: string;
    to?: string;
    code: string;
    systemic?: string[];
  };
  it.each(['before start', 'after start', 'one bad row', 'systemic failure'] as const)(
    'BLE-451 native detail replay: %s',
    async (scenario) => {
      const bodies = graph();
      const start = Date.parse(instant);
      let now = new Date(start - 1000).toISOString();
      const mutate =
        scenario === 'one bad row'
          ? [target]
          : scenario === 'systemic failure'
            ? (systemic ?? [])
            : [];
      for (const url of mutate) {
        const previous = Buffer.from(bodies.get(url)!).toString();
        const next = corrupt(previous);
        expect(next, `fault did not match ${url}`).not.toBe(previous);
        bodies.set(url, next);
      }
      const calls: string[] = [];
      const scope = { kind: 'date-bounded', from, to: to ?? null } as const;
      const attempt = await adapter.collect(
        { runId: RunIdSchema.parse('run:detail-replay'), scope },
        {
          clock: () => now,
          transport: {
            async get(url, _signal, budget) {
              calls.push(url);
              if (budget) budget.remainingRequests--;
              if (url === target && scenario === 'after start')
                now = new Date(start + 1000).toISOString();
              const supplied = bodies.get(url);
              if (
                supplied === undefined ||
                (scenario === 'systemic failure' && !systemic && url === target)
              )
                throw new SourceError('http', 'Missing or inaccessible saved response', 503);
              const body = typeof supplied === 'string' ? Buffer.from(supplied) : supplied;
              return {
                url,
                status: 200,
                body,
                attempts: 1,
                capturedAt: now,
                contentType: 'text/html',
                capture: {
                  sha256: createHash('sha256').update(body).digest('hex'),
                  bodyPath: '/offline/body',
                  provenancePath: '/offline/proof',
                },
              };
            },
          },
        },
      );
      const diagnostics = attempt.sources.flatMap((s) => s.diagnostics);
      const observations = attempt.sources.flatMap((s) => s.observations);
      const selected = observations.find((o) => o.eventUrl === target);
      const drops = diagnostics.filter((d) => d.code.startsWith('row-dropped-'));
      expect(calls.filter((u) => u === target)).toHaveLength(1);
      if (scenario === 'systemic failure') {
        expect(attempt.disposition).toBe('quarantined');
        expect(attempt.acceptedPartitions).toEqual([]);
        if (systemic) {
          expect(
            attempt.sources.every((s) => s.scopeComplete),
            JSON.stringify(diagnostics),
          ).toBe(true);
          expect(drops).toHaveLength(systemic.length);
          expect(attempt.reasons).toContainEqual(
            expect.objectContaining({ code: 'row-drop-limit-exceeded' }),
          );
        } else {
          expect(attempt.sources.some((s) => !s.scopeComplete)).toBe(true);
          expect(drops).toEqual([]);
        }
        return;
      }
      expect(attempt.disposition, JSON.stringify(diagnostics)).toBe('accepted');
      expect(attempt.sources.every((s) => s.scopeComplete)).toBe(true);
      expect(observations.filter((o) => o.eventUrl !== target).length).toBeGreaterThanOrEqual(4);
      if (scenario === 'before start') expect(selected?.facts.schedule.show?.instant).toBe(instant);
      else expect(selected).toBeUndefined();
      if (scenario === 'one bad row') {
        expect(drops).toEqual([
          expect.objectContaining({
            code,
            evidence: [
              expect.objectContaining({
                url: target,
                locator: 'row:1',
                captureHash: createHash('sha256').update(bodies.get(target)!).digest('hex'),
              }),
            ],
          }),
        ]);
      } else {
        expect(drops).toEqual([]);
        if (scenario === 'after start')
          expect(diagnostics.some((d) => d.code === 'dropped-row-status-notice')).toBe(false);
      }
    },
  );
}
