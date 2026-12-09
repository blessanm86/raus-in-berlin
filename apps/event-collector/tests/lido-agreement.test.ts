import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { RunIdSchema } from '@raus-in-berlin/events';
import { cardFacts, parseCard, normalize, type Card } from '../src/venues/lido/normalize.js';
import { document, one, cls } from '../src/venues/lido/html.js';
import { SOURCE } from '../src/venues/lido/definition.js';
const fixture = JSON.parse(
  readFileSync(
    new URL('./fixtures/lido-audit/mixed-production-2026-11-19.json', import.meta.url),
    'utf8',
  ),
) as {
  pairs: {
    eventUrl: string;
    views: { url: string; sha256: string; capturedAt: string; html: string }[];
  }[];
};
const parse = (v: (typeof fixture.pairs)[number]['views'][number]) =>
  parseCard(
    one(document(Buffer.from(v.html)), (n) => cls(n, 'event-ticket'), 'selected-original-card'),
    {
      sourceId: SOURCE,
      runId: RunIdSchema.parse('run:lido-mixed-original'),
      url: v.url,
      captureHash: v.sha256,
      locator: 'selected original production row',
      excerpt: null,
    },
  );
describe('Lido witnessed mixed-view agreement without rewriting source labels', () => {
  it.each(fixture.pairs)('agrees only on witnessed equivalent labels for $eventUrl', (item) => {
    const [english, german] = item.views.map(parse) as [Card, Card];
    expect(english.url).toBe(item.eventUrl);
    expect(german.url).toBe(item.eventUrl);
    expect(english.type).toBe('Concert');
    expect(german.type).toBe('Konzert');
    expect(cardFacts(english)).toBe(cardFacts(german));
    const left = normalize(english, item.views[0]!.capturedAt, []),
      right = normalize(german, item.views[1]!.capturedAt, []);
    expect(left.facts.sourceLabels).toContainEqual({ field: 'event_type', value: 'Concert' });
    expect(right.facts.sourceLabels).toContainEqual({ field: 'event_type', value: 'Konzert' });
    expect(left.identity).toEqual(right.identity);
    expect(left.facts.schedule.show?.localDate).toBe(right.facts.schedule.show?.localDate);
    if (item.eventUrl.endsWith('senta')) {
      expect(english.statusText).toBe('sold out');
      expect(german.statusText).toBe('Ausverkauft');
      expect(left.facts.availability).toBe('sold_out');
      expect(right.facts.availability).toBe('sold_out');
    }
    if (item.eventUrl.endsWith('oathbreaker')) {
      expect(english.statusText).toBe('new venue');
      expect(german.statusText).toBe('Verlegt');
      expect(right.facts.locationIds).toEqual(['location:lido-offsite-kesselhaus']);
    }
  });
  it.each([
    ['title', 'Another performance'],
    ['date', '2026-12-03'],
    ['show', '21:00'],
    ['doors', '18:30'],
    ['type', 'Theatre'],
    ['type', 'concert'],
    ['type', null],
    ['location', 'location:lido-offsite-kesselhaus'],
  ] as const)('still rejects disagreement in %s (%s)', (field, value) => {
    const original = parse(fixture.pairs[0]!.views[0]!);
    expect(cardFacts({ ...original, [field]: value })).not.toBe(cardFacts(original));
  });
  it('keeps required agreement independent of optional notice wording', () => {
    const original = parse(fixture.pairs[0]!.views[0]!);
    expect(
      cardFacts({
        ...original,
        subtitle: 'Different subtitle',
        status: null,
        statusText: 'VIP sale',
        notice: 'New billing',
      }),
    ).toBe(cardFacts(original));
  });
  it('preserves arbitrary unrecognized event types but does not invent translations', () => {
    const original = parse(fixture.pairs[0]!.views[0]!);
    expect(cardFacts({ ...original, type: 'Theatre' })).toBe(
      cardFacts({ ...original, type: 'Theatre' }),
    );
    expect(cardFacts({ ...original, type: 'Theatre' })).not.toBe(
      cardFacts({ ...original, type: 'Theater' }),
    );
  });
});
