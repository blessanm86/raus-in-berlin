import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { RunIdSchema } from '@raus-in-berlin/events';
import { createInventoryParser } from '../src/venues/heimathafen-neukoelln/adapter.js';
import { API } from '../src/venues/heimathafen-neukoelln/definition.js';
import { hash } from '../src/venues/heimathafen-neukoelln/normalize.js';
import type { SourceResult } from '../src/sources/transport.js';
import { fixture } from './helpers/five-provider-fixture.js';
import { collect } from '../src/collector/collect.js';
const posts = JSON.parse(
    readFileSync(
      new URL('./fixtures/heimathafen-audit/official-records.json', import.meta.url),
      'utf8',
    ),
  ),
  terms = JSON.parse(
    readFileSync(
      new URL('./fixtures/heimathafen-audit/official-terms.json', import.meta.url),
      'utf8',
    ),
  );
function parse(run: string, pretty = false, records = structuredClone(posts)) {
  const runId = RunIdSchema.parse(run),
    parser = createInventoryParser({
      runId,
      timestamp: pretty ? '2026-10-24T13:00:00.000Z' : '2026-10-24T12:00:00.000Z',
    });
  const response = (kind: string, values: unknown[]): SourceResult => {
    const body = Buffer.from(JSON.stringify(values, null, pretty ? 2 : undefined));
    return {
      url: API + kind + '?per_page=100&page=1',
      status: 200,
      contentType: 'application/json',
      body,
      attempts: 1,
      capture: {
        sha256: hash(body.toString()),
        bodyPath: '/controlled/original-fields',
        provenancePath: '/controlled/proof',
      },
      safePaginationHeaders: {
        'x-wp-total': String(values.length),
        'x-wp-totalpages': String(Math.ceil(values.length / 100)),
      },
    };
  };
  for (const kind of ['events_cat', 'events_tag'])
    parser.parse(
      response(
        kind,
        terms.filter((t: { taxonomy: string }) => t.taxonomy === kind),
      ),
    );
  return parser.parse(response('events', records)).observations;
}
describe('Heimathafen semantic payload fingerprints', () => {
  it('keeps all original hashes stable across different run/time/capture metadata while retaining current notice evidence', () => {
    const a = parse('run:heim-hash-first'),
      b = parse('run:heim-hash-second', true);
    expect(a).toHaveLength(27);
    expect(a.some((o) => o.facts.notices.length)).toBe(true);
    expect(b.map((o) => [o.id, o.identity, o.payloadHash])).toEqual(
      a.map((o) => [o.id, o.identity, o.payloadHash]),
    );
    for (const o of b) {
      expect(o.evidence.some((e) => e.runId === 'run:heim-hash-second')).toBe(true);
      for (const n of o.facts.notices)
        expect(n.evidence.every((e) => e.runId === 'run:heim-hash-second')).toBe(true);
    }
    const old = a.find((o) => o.facts.notices.length)!,
      next = b.find((o) => o.id === old.id)!;
    expect(next.facts.notices[0]!.evidence[0]!.captureHash).not.toBe(
      old.facts.notices[0]!.evidence[0]!.captureHash,
    );
  });
  it('still changes the fingerprint for a controlled actual notice-content change with unchanged native identity', () => {
    const a = parse('run:heim-content-before'),
      records = structuredClone(posts),
      post = records.find((p: { id: number }) => p.id === 31264);
    post.acf.event_note += ' Controlled source-note change.';
    const b = parse('run:heim-content-after', false, records);
    const old = a.find((o) => o.identity.productionId === '31264')!,
      next = b.find((o) => o.id === old.id)!;
    expect(next.identity).toEqual(old.identity);
    expect(next.payloadHash).not.toBe(old.payloadHash);
    expect(next.facts.notices.some((n) => n.text.includes('Controlled source-note change.'))).toBe(
      true,
    );
  });
  it('runs the real collector twice without fingerprint or semantic revision churn and without model calls', async () => {
    const f = await fixture(),
      request = { venueIds: ['venue:heimathafen-neukoelln'], allPublished: true },
      a = await collect(request, f.services),
      b = await collect(request, f.services);
    expect(a.summary.accepted).toBe(1);
    expect(b.summary.accepted).toBe(1);
    expect(a.committed && b.committed).toBe(true);
    expect(b.master!.sourceOccurrences.map((o) => [o.id, o.identity, o.payloadHash])).toEqual(
      a.master!.sourceOccurrences.map((o) => [o.id, o.identity, o.payloadHash]),
    );
    expect(b.master!.occurrences.map((o) => [o.id, o.revision])).toEqual(
      a.master!.occurrences.map((o) => [o.id, o.revision]),
    );
    expect(b.master!.revisions).toEqual(a.master!.revisions);
    expect(
      b.master!.sourceOccurrences.every((o) => o.evidence.some((e) => e.runId === b.runId)),
    ).toBe(true);
    expect(f.model).not.toHaveBeenCalled();
  }, 30000);
});
