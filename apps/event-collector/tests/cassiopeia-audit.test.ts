import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { describe, it, expect } from 'vitest';
const base = new URL('./fixtures/cassiopeia-audit/', import.meta.url);
const bytes = (name: string) => readFileSync(new URL(name, base));
const digest = (body: Uint8Array) => createHash('sha256').update(body).digest('hex');
type Flag = { text: string; class: string };
type Detail = {
  url: string;
  title: string;
  date: string;
  show: string;
  doors: string;
  venue: string;
  category: string;
  genre: string | null;
  ticketURL: string | null;
  activeFlags: string[];
};
const inventory = JSON.parse(bytes('inventory.json').toString()) as {
  programmePages: {
    url: string;
    page: { text: string; aria: string };
    next: string[];
    detailURLs: string[];
    cards: { url: string; rawText: string; flags: Flag[] }[];
  }[];
  summerGarden: { detailURLs: string[]; emptyState: { text: string; attrs: { class: string } } };
  details: Detail[];
  expectedUniquePerformances: number;
  duplicateAliases: string[];
};
const manifest = JSON.parse(bytes('manifest.json').toString()) as {
  successfulFinalResponses: number;
  physicalGETAttempts: number;
  requests: { url: string; status: number; attempts: number }[];
  fixtureSHA256: Record<string, string>;
  historical: { path: string; sha256: string; kind: string }[];
};
const examples = JSON.parse(bytes('examples.json').toString()) as {
  examples: {
    expected: Detail;
    fragments: { html: string; sha256: string }[];
    descriptionTexts: string[];
  }[];
};
describe('Cassiopeia audited source evidence (not production adapter)', () => {
  it('retains byte-verifiable small projections and historical sources without rewriting them', () => {
    for (const [path, sha] of Object.entries(manifest.fixtureSHA256))
      expect(digest(bytes(path)), path).toBe(sha);
    for (const e of examples.examples)
      for (const f of e.fragments) expect(digest(Buffer.from(f.html))).toBe(f.sha256);
    for (const old of manifest.historical)
      expect(
        digest(
          readFileSync(new URL('./fixtures/historical-benchmark/' + old.path, import.meta.url)),
        ),
      ).toBe(old.sha256);
    expect(manifest.successfulFinalResponses).toBe(54);
    expect(manifest.requests.every((r) => r.status === 200)).toBe(true);
    expect(manifest.requests.reduce((n, r) => n + r.attempts, 0)).toBe(
      manifest.physicalGETAttempts,
    );
    expect(manifest.physicalGETAttempts).toBe(55);
  });
  it('proves all six actual pages and all43 linked details, with terminal next absent', () => {
    expect(inventory.programmePages.map((p) => p.detailURLs.length)).toEqual([8, 8, 8, 8, 8, 3]);
    for (const [i, p] of inventory.programmePages.entries()) {
      expect(p.page).toEqual({ text: `${i + 1} / 6`, aria: `Page ${i + 1} of 6` });
      expect(p.next).toEqual(i < 5 ? [`?f74de34a_page=${i + 2}`] : []);
    }
    expect(inventory.programmePages.flatMap((p) => p.detailURLs)).toEqual(
      inventory.details.map((d) => d.url),
    );
    expect(new Set(inventory.details.map((d) => d.url)).size).toBe(43);
    const months = [
      'Januar',
      'Februar',
      'März',
      'April',
      'Mai',
      'Juni',
      'Juli',
      'August',
      'September',
      'Oktober',
      'November',
      'Dezember',
    ];
    for (const p of inventory.programmePages)
      for (const card of p.cards) {
        const d = inventory.details.find((d) => d.url === card.url)!;
        expect(card.rawText).toContain(`${d.date.slice(8)}.${d.date.slice(5, 7)}.`);
        expect(card.rawText).toContain(
          months[Number(d.date.slice(5, 7)) - 1] + ` ${d.date.slice(0, 4)}`,
        );
      }
  });
  it('keeps all event types, explicit dates, separate labelled times and missing genre', () => {
    expect(inventory.details.filter((d) => d.category === 'Konzert')).toHaveLength(33);
    expect(inventory.details.filter((d) => d.category === 'Party')).toHaveLength(9);
    expect(inventory.details.filter((d) => d.category === 'Sonstiges')).toHaveLength(1);
    expect(inventory.details.find((d) => d.url.includes('earth-crisis'))).toMatchObject({
      show: '19:30',
      doors: '19:00',
      venue: 'Cassiopeia Berlin',
    });
    expect(inventory.details.find((d) => d.url.includes('matze-rossi'))!.genre).toBeNull();
    expect(inventory.details.find((d) => d.url.includes('empire-of-giants'))!.url).toMatch(
      /jahresabschluss$/,
    );
    const sameDate = inventory.details.filter((d) => d.date === '2026-12-10');
    expect(sameDate).toHaveLength(2);
    expect(new Set(sameDate.map((d) => d.show)).size).toBe(2);
    expect(new Set(sameDate.map((d) => d.ticketURL)).size).toBe(2);
    expect(
      inventory.details
        .map((d) => d.date)
        .sort()
        .at(0),
    ).toBe('2026-10-24');
    expect(
      inventory.details
        .map((d) => d.date)
        .sort()
        .at(-1),
    ).toBe('2027-05-29');
  });
  it('distinguishes active cancellation label from inactive Sold-Out even though both use sold-out CSS class', () => {
    const active = inventory.details.filter((d) => d.activeFlags.length);
    expect(active).toHaveLength(1);
    expect(active[0]!.url).toContain('my-first-time');
    expect(active[0]!.activeFlags).toEqual(['Cancelled']);
    const normal = inventory.programmePages[0]!.cards[0]!;
    expect(normal.rawText).toContain('CancelledSold-Out');
    expect(normal.flags.every((f) => f.class.includes('w-condition-invisible'))).toBe(true);
    const cancelled = inventory.programmePages
      .flatMap((p) => p.cards)
      .find((c) => c.url.includes('my-first-time'))!;
    expect(cancelled.flags.every((f) => f.class.split(/\s+/).includes('sold-out'))).toBe(true);
    expect(
      cancelled.flags.filter((f) => !f.class.includes('w-condition-invisible')).map((f) => f.text),
    ).toEqual(['Cancelled']);
  });
  it('requires corroborating performance evidence for duplicate aliases and preserves distinct support contexts', () => {
    const pair = inventory.details.filter((d) => inventory.duplicateAliases.includes(d.url));
    expect(pair).toHaveLength(2);
    expect(
      new Set(
        pair.map((d) => JSON.stringify([d.title, d.date, d.show, d.doors, d.venue, d.ticketURL])),
      ).size,
    ).toBe(1);
    expect(pair[0]!.ticketURL).toBe(
      'https://www.eventim.de/noapp/event/c-o-f-f-i-n-cassiopeia-21735575',
    );
    expect(inventory.expectedUniquePerformances).toBe(42);
    const contexts = examples.examples
      .filter((e) => e.expected.url.includes('c-o-f-f-i-n'))
      .flatMap((e) => e.descriptionTexts);
    expect(contexts).toContain('Support: TBA');
    expect(contexts).toContain('Support: Klavo');
  });
  it('keeps summer-garden empty proof distinct from club and historical inward relocation', () => {
    expect(inventory.summerGarden.detailURLs).toEqual([]);
    expect(inventory.summerGarden.emptyState.attrs.class).toBe('empty-state w-dyn-empty');
    expect(inventory.summerGarden.emptyState.text).toContain('keine Veranstaltungen');
    const historical = JSON.parse(bytes('historical-relocation.json').toString());
    expect(historical.html).toContain('Verlegt von der Neuen Zukunft ins cassiopeia!');
    expect(historical.expected).toMatchObject({
      direction: 'into-Cassiopeia',
      currentVenue: 'Cassiopeia Berlin',
      notCancellation: true,
    });
  });
});
