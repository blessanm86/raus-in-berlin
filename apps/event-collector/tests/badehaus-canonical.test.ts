import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { RunIdSchema, type EvidenceRef } from '@raus-in-berlin/events';
import { badehausRegistry, SOURCE } from '../src/venues/badehaus/definition.js';
import { document, detailURL } from '../src/venues/badehaus/html.js';
import { parseDetail, type Card } from '../src/venues/badehaus/normalize.js';
const original = JSON.parse(
  readFileSync(
    new URL('./fixtures/badehaus/sahra-canonical-2026-11-19.json', import.meta.url),
    'utf8',
  ),
) as {
  provenance: { url: string; sha256: string; capturedAt: string; runId: string };
  canonical: string;
  wrapperClass: string;
  heading: string;
  title: string;
  paragraphs: string[];
  categoryLinks: string[];
};
const proof: EvidenceRef = {
  sourceId: SOURCE,
  runId: RunIdSchema.parse(original.provenance.runId),
  url: original.provenance.url,
  captureHash: original.provenance.sha256,
  locator: 'original selected canonical/native5074/heading/title/paragraphs/category projections',
  excerpt: null,
};
const card = (url = original.provenance.url): Card => ({
  url: detailURL(url),
  title: 'Sahra PARTY ٣٢',
  date: '2026-12-05',
  time: '23:59',
  raw: 'Sa. 05.12.2026 | 23:59 UHR',
  blurb: 'Arabic Nostalgia Night | Swana FLINTA Edition',
  tickets: [],
  flags: [],
  evidence: [proof],
});
const html = (canonical = original.canonical) =>
  canonical +
  original.categoryLinks.join('') +
  `<div class="${original.wrapperClass}"><div class="single-event-image-wrap"></div>${original.heading}${original.title}${original.paragraphs.join('')}</div>`;
const parse = (canonical = original.canonical, selected = card()) =>
  parseDetail(
    document(Buffer.from(html(canonical))),
    selected,
    badehausRegistry.sources[0]!,
    proof,
    original.provenance.capturedAt,
  ).observation!;
describe('Badehaus original percent-escape canonical representation', () => {
  it('accepts original Unicode canonical against lowercase encoded calendar URL while retaining published links and native identity', () => {
    const o = parse();
    expect(o.identity.nativePerformanceId).toBe('5074');
    expect(o.identity.occurrenceKey).toBe('native:badehaus-event:5074');
    expect(o.identity.aliases).toEqual([]);
    expect(o.eventUrl).toBe('https://badehaus-berlin.com/events/sahra-party-%d9%a3%d9%a2/');
    expect(o.detailUrl).toBe('https://badehaus-berlin.com/events/sahra-party-%D9%A3%D9%A2/');
    expect(o.facts.title).toBe('Sahra PARTY ٣٢');
    expect(o.facts.schedule.show?.localDate).toBe('2026-12-05');
    expect(o.facts.locationIds).toEqual(['location:badehaus']);
  });
  it('permits mixed hex casing without rewriting event URLs or allocating another native occurrence', () => {
    const a = parse(),
      b = parse(
        original.canonical,
        card('https://badehaus-berlin.com/events/sahra-party-%D9%a3%d9%A2/'),
      );
    expect(b.id).toBe(a.id);
    expect(b.identity).toEqual(a.identity);
    expect(b.eventUrl).toBe('https://badehaus-berlin.com/events/sahra-party-%D9%a3%d9%A2/');
  });
  it.each([
    ['different Unicode digit', 'https://badehaus-berlin.com/events/sahra-party-٣٣/'],
    ['case-sensitive path', 'https://badehaus-berlin.com/events/Sahra-party-٣٢/'],
    ['encoded slash', 'https://badehaus-berlin.com/events/sahra-party-%2F/'],
    ['double encoding', 'https://badehaus-berlin.com/events/sahra-party-%25d9%25a3%25d9%25a2/'],
    ['another host', 'https://other.example/events/sahra-party-٣٢/'],
    ['extra query', 'https://badehaus-berlin.com/events/sahra-party-٣٢/?view=other'],
    ['credentials', 'https://user:pass@badehaus-berlin.com/events/sahra-party-٣٢/'],
    ['secret query', 'https://badehaus-berlin.com/events/sahra-party-٣٢/?token=controlled'],
  ])('rejects %s instead of inventing canonical identity equivalence', (_name, url) => {
    expect(() => parse(`<link rel="canonical" href="${url}" />`)).toThrow();
  });
  it('does not decode encoded path separators into hierarchy', () => {
    expect(() =>
      parse(
        '<link rel="canonical" href="https://badehaus-berlin.com/events/sahra/party/" />',
        card('https://badehaus-berlin.com/events/sahra%2fparty/'),
      ),
    ).toThrow();
  });
});
