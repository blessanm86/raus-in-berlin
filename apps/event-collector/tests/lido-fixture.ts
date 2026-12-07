import { readFileSync } from 'node:fs';
import { parseDocument } from 'htmlparser2';
import { findAll, getOuterHTML } from 'domutils';
import { HOME } from '../src/venues/lido/definition.js';
export const fixture = JSON.parse(
  readFileSync(new URL('./fixtures/lido-audit/fields.json', import.meta.url), 'utf8'),
) as {
  referenceTime: string;
  menu: string;
  teaser: string;
  cards: { url: string; html: string }[];
  details: Record<string, { html: string }>;
};
export const TODAY = HOME + 'events/2026-11-18-kasimir1441',
  ALEX = HOME + 'events/2027-02-14-alex-sampson',
  ALEX2 = ALEX + '-1';
export function graph() {
  const result = new Map<string, string>();
  const selectors = [
    HOME,
    ...Array.from(
      { length: 6 },
      (_, i) => HOME + `?month=${((10 + i) % 12) + 1}&year=${2026 + Math.floor((10 + i) / 12)}`,
    ),
    HOME + '?coming=2027-05-01',
  ];
  for (const url of selectors) {
    const u = new URL(url),
      m = u.searchParams.get('month'),
      y = u.searchParams.get('year'),
      tail = u.searchParams.get('coming');
    const cards = fixture.cards.filter((r) => {
      const date = /data-realdate="(\d{4}-\d{2}-\d{2})/.exec(r.html)![1]!;
      return m ? date.slice(0, 7) === `${y}-${m.padStart(2, '0')}` : tail ? date >= tail : true;
    });
    const doc = parseDocument(fixture.menu);
    for (const n of findAll((n) => n.name === 'a', doc.children)) {
      const value = n.attribs.class!.replace(/ filter__month__list__item--current/g, '');
      n.attribs.class =
        value +
        (new URL(n.attribs.href!, HOME).href === url ? ' filter__month__list__item--current' : '');
    }
    result.set(
      url,
      `<html><body>${getOuterHTML(doc)}${fixture.teaser}<div class="programme">${cards.map((r) => r.html).join('')}</div></body></html>`,
    );
  }
  for (const [url, row] of Object.entries(fixture.details))
    result.set(url, '<html><body><article class="event">' + row.html + '</article></body></html>');
  return result;
}
export function removeCard(input: Map<string, string>, url: string) {
  const row = fixture.cards.find((r) => r.url === url)!;
  for (const [key, body] of input)
    if (new URL(key).pathname === '/') input.set(key, body.replace(row.html, ''));
}
