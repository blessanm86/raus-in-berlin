import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { describe, it, expect } from 'vitest';
import { RunIdSchema, type EvidenceRef } from '@raus-in-berlin/events';
import { astraRegistry, SOURCE } from '../src/venues/astra-kulturhaus/definition.js';
import { document, one, cls } from '../src/venues/astra-kulturhaus/html.js';
import { parseCard, parseDetail } from '../src/venues/astra-kulturhaus/normalize.js';
const f = JSON.parse(
  readFileSync(new URL('./fixtures/astra-audit/date-change-badge.json', import.meta.url), 'utf8'),
) as {
  kind: string;
  nativeURL: string;
  detailCaptured: boolean;
  card: { html: string; sha256: string; startUTF16: number; endUTF16: number };
  originalListing: { url: string; sha256: string };
};
const stamp = '2026-11-09T10:30:00.000Z',
  ev: EvidenceRef = {
    sourceId: SOURCE,
    runId: RunIdSchema.parse('run:astra-unreviewed-date-badge'),
    url: f.originalListing.url,
    captureHash: f.originalListing.sha256,
    locator: 'exact-original-listing-badge-no-detail-proof',
    excerpt: null,
  },
  card = (value = f.card.html) =>
    parseCard(
      one(document(Buffer.from(value)), (n) => cls(n, 'event'), 'card'),
      ev,
      stamp,
    ),
  badge = (value: string) =>
    f.card.html.replace(
      /(<div class="event__status">)[\s\S]*?(<\/div>)/,
      (_m, p: string, t: string) => p + value + t,
    );
describe('Astra unreviewed date-change badge inventory', () => {
  it('binds the actual listing-only subtree', () => {
    expect(f.kind).toBe(
      'exact-original-listing-card-unreviewed-date-change-badge-no-detail-capture',
    );
    expect(f.detailCaptured).toBe(false);
    expect(createHash('sha256').update(f.card.html).digest('hex')).toBe(f.card.sha256);
    expect(f.card.html.length).toBe(f.card.endUTF16 - f.card.startUTF16);
  });
  it('retains raw Verschoben and independent March7date/21show/20doors despite Feb10nativeURL', () => {
    const c = card();
    expect(c.status).toBe('date_change');
    expect(c.statusText).toBe('Verschoben');
    expect(c.date).toBe('2017-03-07');
    expect(c.show).toBe('21:00');
    expect(c.doors).toBe('20:00');
    expect(c.url).toBe(f.nativeURL);
    expect(c.url).toContain('2017-02-10');
  });
  it('case folds only the exact known badge', () => {
    const c = card(badge('VERSCHOBEN'));
    expect(c.status).toBe('date_change');
    expect(c.statusText).toBe('VERSCHOBEN');
  });
  it.each(['Postponed!', 'New date', 'Verschoben!', 'Verschobene Show', 'Verschoben?'])(
    'rejects unreviewed badge%s',
    (value) => expect(() => card(badge(value))).toThrow('unrecognized-event-status'),
  );
  it('still rejects duplicate status fields', () =>
    expect(() =>
      card(
        f.card.html.replace('</article>', '<div class="event__status">Verschoben</div></article>'),
      ),
    ).toThrow('ambiguous-event-status'));
  it.each([
    f.card.html,
    f.card.html.replace(
      /(<div class="event__subtitle">)[\s\S]*?(<\/div>)/,
      '$1VERLEGT AUF DEN 7.3.2017 KARTEN BEHALTEN IHRE GÜLTIGKEIT!$2',
    ),
  ])(
    'controlled synthetic selected header quarantines incomplete selected header before any positive facts',
    (value) => {
      const c = card(value),
        syntheticHeader = value
          .replace('<article class="event', '<header class="event event--header')
          .replace('</article>', '</header>'),
        body = '<main class="page-content">' + syntheticHeader + '</main>';
      expect(() =>
        parseDetail(document(Buffer.from(body)), c.url, c, astraRegistry.sources[0]!, ev, stamp),
      ).toThrow('missing-selected-structured-data');
    },
  );
});
