import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
const base = new URL('./fixtures/schokoladen-audit/', import.meta.url);
const bytes = (name: string) => readFileSync(new URL(name, base));
const hash = (body: Uint8Array) => createHash('sha256').update(body).digest('hex');
const inventory = JSON.parse(bytes('inventory.json').toString()) as {
  records: { id: number; date: string; title: string }[];
  programmePages: { url: string; dates: string[]; next: string[] }[];
};
const examples = JSON.parse(bytes('examples.json').toString()) as {
  examples: {
    id: number;
    feed: { id: number; date: string; title: string; body: string };
    detail: {
      id: number;
      date: string;
      time: string;
      subtitle: string | null;
      description: string;
    };
    html: { fragments: string[] };
  }[];
};
const manifest = JSON.parse(bytes('manifest.json').toString()) as {
  requestCount: number;
  requests: { status: number; sha256: string }[];
  fixtureSHA256: Record<string, string>;
  historical: { path: string; sha256: string };
};
const example = (id: number) => examples.examples.find((e) => e.id === id)!;
describe('Schokoladen audited source contract (offline evidence, not adapter)', () => {
  it('keeps small projections byte-verifiable and original historical anchor unchanged', () => {
    for (const [path, sha] of Object.entries(manifest.fixtureSHA256))
      expect(hash(bytes(path)), path).toBe(sha);
    expect(
      hash(
        readFileSync(
          new URL('./fixtures/historical-benchmark/' + manifest.historical.path, import.meta.url),
        ),
      ),
    ).toBe(manifest.historical.sha256);
    expect(manifest.requestCount).toBe(18);
    expect(manifest.requests.every((r) => r.status === 200)).toBe(true);
  });
  it('retains all71 ID/date occurrences instead of collapsing65 recurring IDs', () => {
    expect(inventory.records).toHaveLength(71);
    expect(new Set(inventory.records.map((r) => `${r.id}:${r.date}`)).size).toBe(71);
    expect(new Set(inventory.records.map((r) => r.id)).size).toBe(65);
    expect(inventory.records.filter((r) => r.id === 10).map((r) => r.date)).toEqual([
      '2026-11-01',
      '2026-12-06',
      '2027-01-03',
    ]);
    expect(example(10).detail.date).toBe('2026-11-01');
  });
  it('matches feed dates to all linked pages and requires explicit final-page termination', () => {
    expect(inventory.programmePages.map((p) => p.dates.length)).toEqual([
      10, 10, 10, 10, 10, 10, 10, 1,
    ]);
    expect(inventory.programmePages.flatMap((p) => p.dates)).toEqual(
      inventory.records.map((r) => r.date),
    );
    for (const [index, page] of inventory.programmePages.entries())
      expect(page.next).toEqual(index < 7 ? [`?page=${index + 2}`] : []);
  });
  it('keeps generic API time distinct from explicit doors/show/DJ evidence', () => {
    expect(example(8019).detail.time).toBe('19:00');
    expect(example(8019).html.fragments.join('')).toContain(
      'doors 19:00 - show 20:00 - DJs after 22:00',
    );
    expect(example(8046).detail.subtitle).toBeNull();
    for (const file of ['historical-time.html', 'wrapped-time.synthetic.html'])
      expect(bytes(file).toString()).toContain('doors 19:00 - show 20:00 - DJs after 22:00');
    expect(bytes('wrapped-time.synthetic.html').toString()).toContain(
      '<div class="time-wrapper"><span>',
    );
  });
  it('retains cancellation/pub context, move and postponed-unknown-date notes', () => {
    expect(example(7942).feed.title).toContain('CANCELLED (Melanie Baker)');
    expect(example(7942).feed.body).toContain('Die Kneipe ist ab 20:00');
    expect(example(7882).feed.body).toContain('Verlegt vom 26.03. auf den 12.11.26');
    expect(example(7622).feed.body).toContain('Wird wegen Krankheit verschoben - Infos folgen!');
  });
  it('distinguishes current sold-out title evidence from unrelated biography history', () => {
    expect(example(8046).feed.title).toContain('(ausverkauft)');
    expect(example(8036).feed.body).toContain('sold out headlines');
    expect(example(8036).feed.title).not.toMatch(/sold.out|ausverkauft/i);
  });
});
