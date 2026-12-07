import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { describe, it, expect } from 'vitest';
import { parseDocument } from 'htmlparser2';
import { textContent } from 'domutils';
const base = new URL('./fixtures/pfefferberg-audit/', import.meta.url);
const bytes = (name: string) => readFileSync(new URL(name, base));
const hash = (body: Uint8Array) => createHash('sha256').update(body).digest('hex');
interface Fragment {
  html: string;
  sha256: string;
  startUTF16: number;
  endUTF16: number;
}
interface Card {
  id: string;
  productionId: string;
  occurrenceId: string;
  url: string;
  localDate: string;
  localTime: string;
  title: string;
  literalClassLabels: { slug: string; display: string | null }[];
}
const manifest = JSON.parse(bytes('manifest.json').toString()) as {
  successfulResponses: number;
  physicalGETAttempts: number;
  requests: {
    status: number;
    attempts: number;
    sha256: string;
    bodyPath: string;
    provenanceSHA256: string;
  }[];
  fixtureSHA256: Record<string, string>;
};
const inventory = JSON.parse(bytes('inventory.json').toString()) as {
  calendars: {
    heading: string;
    url: string;
    monthSections: {
      id: string;
      triggers: { year: string; month: string; href: string | null }[];
    }[];
    cards: Card[];
  }[];
  distinctOccurrences: number;
  distinctProductions: number;
};
const examples = JSON.parse(bytes('examples.json').toString()) as {
  calendars: { fragments: Fragment[] }[];
  details: {
    url: string;
    expected: {
      occurrenceId: string;
      productionId: string;
      canonicalProductionURL: string;
      selectedDateTexts: string[];
      localDate: string;
      localTime: string;
      jsonValid: boolean;
      jsonError: string | null;
      statusLabels: string[];
      doorsTime: null;
    };
    fragments: Fragment[];
  }[];
};
const pdf = JSON.parse(bytes('pdf-parity.json').toString()) as {
  novemberTableRows: { occurrenceId: string; localDate: string; localTime: string }[];
  supplementaryAds: { occurrenceId: string }[];
  extraEligibleDatedRowsAbsentFromHTML: unknown[];
};
const context = JSON.parse(bytes('context.json').toString()) as {
  contexts: (Fragment & { kind: string })[];
};
const cards = inventory.calendars.flatMap((c) => c.cards);
const detail = (id: string) => examples.details.find((d) => d.expected.occurrenceId === id)!;
const script = (id: string) =>
  textContent(
    parseDocument(detail(id).fragments.find((f) => f.html.startsWith('<script'))!.html)
      .children[0]!,
  );
describe('Pfefferberg official source audit evidence, not provider implementation', () => {
  it('pins all small fixtures and exact original fragments to retained provenance', () => {
    for (const [file, sha] of Object.entries(manifest.fixtureSHA256))
      expect(hash(bytes(file)), file).toBe(sha);
    expect(manifest.successfulResponses).toBe(19);
    expect(manifest.physicalGETAttempts).toBe(19);
    expect(manifest.requests.every((r) => r.status === 200)).toBe(true);
    for (const f of [
      ...examples.calendars.flatMap((c) => c.fragments),
      ...examples.details.flatMap((d) => d.fragments),
      ...context.contexts,
    ]) {
      expect(hash(Buffer.from(f.html))).toBe(f.sha256);
      expect(f.endUTF16 - f.startUTF16).toBe(f.html.length);
    }
  });
  it('retains linked calendar/navigation, physical garden context and local-only controller proof', () => {
    expect(context.contexts.find((c) => c.kind === 'navigation')!.html).toContain(
      '/spielplan/sonderveranstaltungen/',
    );
    expect(context.contexts.find((c) => c.kind === 'location')!.html).toContain(
      'im Außenbereich vor unserem Theatereingang',
    );
    expect(context.contexts.find((c) => c.kind === 'controller')!.html).toContain(
      'scroll_to_target',
    );
    expect(
      context.contexts
        .filter((c) => c.kind === 'controller')
        .every((c) => !/(?:fetch\(|ajax\(|\$\.get\()/.test(c.html)),
    ).toBe(true);
  });
  it('inventories all three intended calendars and every published occurrence ID separately from productions', () => {
    expect(inventory.calendars.map((c) => [c.heading, c.cards.length])).toEqual([
      ['Theatersaal', 106],
      ['Märchen im Glaspalast', 94],
      ['Sonderveranstaltungen', 1],
    ]);
    expect(cards).toHaveLength(201);
    expect(new Set(cards.map((c) => c.occurrenceId)).size).toBe(201);
    expect(inventory.distinctOccurrences).toBe(201);
    expect(inventory.distinctProductions).toBe(171);
    for (const c of cards) {
      expect(new URL(c.url).searchParams.getAll('eventdate_id')).toEqual([c.occurrenceId]);
      expect(c.id.split('-').slice(-2)).toEqual([c.productionId, c.occurrenceId]);
    }
  });
  it('does not use the final advertised month as an occurrence cutoff', () => {
    for (const c of inventory.calendars) {
      expect(c.monthSections).toHaveLength(8);
      expect(c.monthSections.at(-1)!.id).toBe('month-switch-2027-5');
      expect(
        c.monthSections.at(-1)!.triggers.every((t) => t.href === null && Number(t.month) <= 5),
      ).toBe(true);
    }
    const late = cards.find((c) => c.occurrenceId === '32252')!;
    expect(late.localDate).toBe('2027-11-23');
    expect(detail('32252').expected.selectedDateTexts).toEqual([
      'Di, 23.11.2027 20:00 Uhr',
      'Di, 23.11.2027 20:00 Uhr',
    ]);
  });
  it('preserves distinct query-bearing performances despite identical canonical production URLs', () => {
    const a = detail('27910'),
      b = detail('31353');
    expect(a.expected.productionId).toBe(b.expected.productionId);
    expect(a.expected.canonicalProductionURL).toBe(b.expected.canonicalProductionURL);
    expect(a.expected.localDate).toBe('2026-10-29');
    expect(b.expected.localDate).toBe('2026-10-30');
    expect(JSON.parse(script('27910')).startDate).toBe('2026-10-29T20:00:00+01:00');
    expect(JSON.parse(script('31353')).startDate).toBe('2026-10-30T20:00:00+01:00');
  });
  it('keeps same-day Dinner performances separate by source occurrence ID and selected time', () => {
    const a = detail('31343').expected,
      b = detail('31344').expected;
    expect(a.canonicalProductionURL).toBe(b.canonicalProductionURL);
    expect(a.localDate).toBe(b.localDate);
    expect(a.localTime).toBe('15:30');
    expect(b.localTime).toBe('17:00');
    expect(a.selectedDateTexts.every((t) => t.includes('15:30'))).toBe(true);
    expect(b.selectedDateTexts.every((t) => t.includes('17:00'))).toBe(true);
  });
  it('retains strict malformed JSON diagnostics rather than applying string repair', () => {
    expect(examples.details.filter((d) => d.expected.jsonValid)).toHaveLength(2);
    expect(examples.details.filter((d) => !d.expected.jsonValid)).toHaveLength(9);
    for (const d of examples.details) {
      if (d.expected.jsonValid)
        expect(() => JSON.parse(script(d.expected.occurrenceId))).not.toThrow();
      else {
        expect(d.expected.jsonError).toContain('Bad control character');
        expect(() => JSON.parse(script(d.expected.occurrenceId))).toThrow();
        expect(d.expected.selectedDateTexts).toHaveLength(2);
      }
    }
  });
  it('preserves current cancellation and sold-out labels over generic raw metadata tokens', () => {
    expect(detail('32536').expected.statusLabels).toEqual(['+++ Abgesagt +++']);
    expect(script('32536')).toContain('https://schema.org/EventScheduled');
    expect(script('32536')).toContain('https://schema.org/InStock');
    expect(cards.find((c) => c.occurrenceId === '32536')!.title).toContain('Abgesagt');
    expect(detail('29935').expected.statusLabels).toEqual(['+++ Ausverkauft +++']);
    expect(script('29935')).toContain('https://schema.org/InStock');
    expect(cards.filter((c) => /Abgesagt/i.test(c.title))).toHaveLength(2);
  });
  it('matches all27 printed November performances and seven dated adverts to existing HTML rows', () => {
    expect(pdf.novemberTableRows).toHaveLength(27);
    for (const r of pdf.novemberTableRows)
      expect(cards.find((c) => c.occurrenceId === r.occurrenceId)).toMatchObject({
        localDate: r.localDate,
        localTime: r.localTime,
      });
    expect(pdf.supplementaryAds).toHaveLength(7);
    expect(pdf.extraEligibleDatedRowsAbsentFromHTML).toEqual([]);
  });
  it('preserves original historical cancellation overriding valid but stale JSON-LD', () => {
    const raw = readFileSync(
      new URL(
        './fixtures/historical-benchmark/agent-research/benchmark/fixtures/pfefferberg/dracula.html',
        import.meta.url,
      ),
    );
    expect(hash(raw)).toBe('9a37441310de75f6470a40e447c0270e07cfcf093915cc51cb5b6cdc6d10975e');
    const html = raw.toString();
    const json = JSON.parse(
      /<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/.exec(html)![1]!,
    );
    expect(json.eventStatus).toBe('https://schema.org/EventScheduled');
    expect(html).toContain('ABGESAGT');
    expect(json.startDate).toBe('2026-10-21T19:30:00+02:00');
  });
  it('does not turn box-office hours into doors times or opaque category slugs into genre guesses', () => {
    expect(examples.details.every((d) => d.expected.doorsTime === null)).toBe(true);
    expect(cards.find((c) => c.occurrenceId === '32536')!.literalClassLabels).toContainEqual({
      slug: 'eventcat-kategorie-fur-alle',
      display: 'Lesungen/Buchpremieren',
    });
    expect(inventory.calendars[2]!.cards[0]!.title).toContain('IM OSTEN');
  });
});
