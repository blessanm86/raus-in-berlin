import { readFileSync } from 'node:fs';
import { parseDocument } from 'htmlparser2';
import { findAll, getOuterHTML } from 'domutils';
import { fixture, graph } from './lido-fixture.js';
import { HOME } from '../src/venues/lido/definition.js';
export const german = JSON.parse(
  readFileSync(
    new URL('./fixtures/lido-audit/german-hosted-2026-11-19.json', import.meta.url),
    'utf8',
  ),
) as {
  provenance: { sha256: string; capturedAt: string };
  cards: {
    url: string;
    html: string;
    expected: {
      localDate: string;
      doors: string;
      show: string;
      availability: string;
      location: string;
      rawType: string | null;
      rawStatusLabel: string | null;
    };
  }[];
  menu: string;
  teaserHTML: string;
};
export const CASSIA = HOME + 'events/2026-11-20-cassia';
// Controlled detail envelopes: original English selected fields with only witnessed German presentation aliases.
// They are NOT missing native German detail captures and cannot prove hosted graph completeness.
function localized(html: string) {
  return html
    .replace(
      /(<div class="event-ticket__meta__date__month">)([^<]+)(<\/div>)/g,
      (_all, a, value, b) =>
        a + (({ February: 'Februar' } as Record<string, string>)[value] ?? value) + b,
    )
    .replaceAll('>Doors</div>', '>Einlass</div>')
    .replaceAll('>Sun</div>', '>So</div>')
    .replaceAll('>Su</div>', '>So</div>')
    .replaceAll('>Fri</div>', '>Fr</div>')
    .replaceAll('>Concert</div>', '>Konzert</div>');
}
export function germanGraph(listedTeaser = false) {
  const old = graph(),
    result = new Map<string, string>(),
    c = fixture.cards.find((r) => r.url === CASSIA)!;
  const cassia = localized(c.html);
  const cards = [
    ...german.cards,
    ...(listedTeaser
      ? [
          {
            url: CASSIA,
            html: cassia,
            expected: {
              localDate: '2026-11-20',
              doors: '19:00',
              show: '20:00',
              availability: 'unknown',
              location: 'location:lido',
              rawType: 'Konzert',
              rawStatusLabel: null,
            },
          },
        ]
      : []),
  ];
  for (const url of [...old.keys()].filter((u) => new URL(u).pathname === '/')) {
    const u = new URL(url),
      m = u.searchParams.get('month'),
      y = u.searchParams.get('year'),
      tail = u.searchParams.get('coming');
    const selected = cards.filter((r) =>
      m
        ? r.expected.localDate.slice(0, 7) === `${y}-${m.padStart(2, '0')}`
        : tail
          ? r.expected.localDate >= tail
          : true,
    );
    const menu = parseDocument(german.menu);
    for (const n of findAll((n) => n.name === 'a', menu.children)) {
      n.attribs.class =
        n.attribs.class!.replace(/ filter__month__list__item--current/g, '') +
        (new URL(n.attribs.href!, HOME).href === url ? ' filter__month__list__item--current' : '');
    }
    result.set(
      url,
      `<html><body>${getOuterHTML(menu)}${german.teaserHTML}${selected.map((r) => r.html).join('')}</body></html>`,
    );
  }
  result.set(
    CASSIA,
    '<article class="event">' +
      cassia.replace(/^<article/, '<header').replace(/<\/article>$/, '</header>') +
      '<div class="event-purchase"></div></article>',
  );
  for (const [url, detail] of Object.entries(fixture.details))
    if (url.includes('alex-sampson'))
      result.set(url, '<article class="event">' + localized(detail.html) + '</article>');
  return result;
}
