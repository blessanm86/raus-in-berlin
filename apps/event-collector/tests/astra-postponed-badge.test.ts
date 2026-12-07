import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { it, expect } from 'vitest';
import { RunIdSchema, type EvidenceRef } from '@raus-in-berlin/events';
import { astraRegistry, SOURCE } from '../src/venues/astra-kulturhaus/definition.js';
import { document, one, cls } from '../src/venues/astra-kulturhaus/html.js';
import { parseCard, parseDetail } from '../src/venues/astra-kulturhaus/normalize.js';
const f = JSON.parse(
    readFileSync(new URL('./fixtures/astra-audit/postponed-badge.json', import.meta.url), 'utf8'),
  ) as {
    kind: string;
    nativeURL: string;
    detailCaptured: boolean;
    card: { html: string; sha256: string; startUTF16: number; endUTF16: number };
    originalListing: { url: string; sha256: string };
  },
  stamp = '2026-11-09T10:40:00.000Z',
  ev: EvidenceRef = {
    sourceId: SOURCE,
    runId: RunIdSchema.parse('run:astra-postponed-badge'),
    url: f.originalListing.url,
    captureHash: f.originalListing.sha256,
    locator: 'exact-original-postponed-listing-no-detail-capture',
    excerpt: null,
  },
  read = (value = f.card.html) =>
    parseCard(
      one(document(Buffer.from(value)), (n) => cls(n, 'event'), 'card'),
      ev,
      stamp,
    );
it('binds actual postponed card and retains literal status/date/clocks without interpreting target venue/date', () => {
  expect(f.kind).toBe('exact-original-listing-postponed-badge-no-detail-capture');
  expect(f.detailCaptured).toBe(false);
  expect(createHash('sha256').update(f.card.html).digest('hex')).toBe(f.card.sha256);
  expect(f.card.html.length).toBe(f.card.endUTF16 - f.card.startUTF16);
  expect(read()).toMatchObject({
    url: f.nativeURL,
    date: '2017-09-05',
    show: '21:00',
    doors: '20:00',
    status: 'date_change',
    statusText: 'postponed',
  });
  expect(read().subtitle).toContain('1. NOVEMBER IM TEMPODROM');
});
it('case folds the exact observed English label', () =>
  expect(read(f.card.html.replace('>postponed<', '>POSTPONED<')).status).toBe('date_change'));
it.each(['postponed!', 'postpone', 'rescheduled', 'unknown'])(
  'still rejects unreviewed/decorated label%s',
  (v) =>
    expect(() => read(f.card.html.replace('>postponed<', '>' + v + '<'))).toThrow(
      'unrecognized-event-status',
    ),
);
it('controlled synthetic selected header stays quarantined without independent strict metadata', () => {
  const c = read(),
    synthetic = f.card.html
      .replace('<article class="event', '<header class="event event--header')
      .replace('</article>', '</header>');
  expect(() =>
    parseDetail(
      document(Buffer.from('<main class="page-content">' + synthetic + '</main>')),
      c.url,
      c,
      astraRegistry.sources[0]!,
      ev,
      stamp,
    ),
  ).toThrow('missing-selected-structured-data');
});
