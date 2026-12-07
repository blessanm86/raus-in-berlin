import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import type { SourceResult } from '../src/sources/transport.js';
import { EN, DE } from '../src/venues/bi-nuu/definition.js';
export interface Case {
  name: string;
  item: Record<string, any>;
  schema: Record<string, any>;
  date: string;
  listingSubtitle?: string;
  listingSupport?: string;
}
export const cases = JSON.parse(
  readFileSync(new URL('./fixtures/bi-nuu/cases.json', import.meta.url), 'utf8'),
) as Case[];
const esc = (s: string) =>
  s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
const js = (v: any): string =>
  typeof v === 'object' && v !== null
    ? Array.isArray(v)
      ? '[' + v.map(js).join(',') + ']'
      : '{' +
        Object.entries(v)
          .map(([k, x]) => k + ':' + js(x))
          .join(',') +
        '}'
    : JSON.stringify(v);
const bootstrap = (mode: string, value: unknown) =>
  `<script>kit.start(app,element,{data: [null,{type:"data",data:{${mode}:${js(value)}},uses:{}}],form: null,error: null});</script>`;
const wrap = (html: string, script: string) =>
  Buffer.from('<html><body>' + html + script + '</body></html>');
export function inventory(selected: Case[] = cases, lang: 'en' | 'de' = 'en') {
  const rows = selected.map((c) => {
    const { doors, tickets, ...r } = c.item;
    return {
      ...r,
      subtitle: c.listingSubtitle ?? r.subtitle,
      subtitle_2: c.listingSupport ?? String(r.subtitle_2).replace(/^Support: /, ''),
    };
  });
  return wrap(
    `<main id="mod-page-events"><div class="event-items-program">${selected
      .map((c) => {
        const date = c.date.split(' – ')[0]!.trim().slice(0, -2);
        return `<article><a class="event-item" href="/${lang}/events/${c.item.id}"><h1 class="event-title">${esc(c.item.title)}</h1><time class="event-date-time">${esc(lang === 'de' ? date.replace(/^Th/, 'Do').replace(/^We/, 'Mi').replace(/^Tu/, 'Di').replace(/^Su/, 'So') : date)}</time></a></article>`;
      })
      .join('')}</div></main>`,
    bootstrap('events', rows),
  );
}
export function detail(c: Case) {
  return wrap(
    `<div class="single-event-head"><h1>${esc(c.item.title)}</h1><div class="single-event-date">${esc(c.date)}</div></div><div class="sidebar-group"><h2>Tickets</h2>${c.item.soldout ? '<p>The event is sold out!</p>' : ''}</div><script type="application/ld+json">${JSON.stringify(c.schema)}</script>`,
    bootstrap('item', c.item),
  );
}
export function response(url: string, body: Uint8Array): SourceResult {
  return {
    url,
    status: 200,
    contentType: 'text/html;charset=utf-8',
    body,
    attempts: 1,
    capture: {
      sha256: createHash('sha256').update(body).digest('hex'),
      bodyPath: '/controlled/bi-nuu-body',
      provenancePath: '/controlled/bi-nuu-proof',
    },
  };
}
export const graph = (selected: Case[] = cases.slice(0, 5)) =>
  new Map<string, Uint8Array>([
    [EN, inventory(selected)],
    [DE, inventory(selected, 'de')],
    ...selected.map((c) => [EN + '/' + c.item.id, detail(c)] as const),
  ]);
