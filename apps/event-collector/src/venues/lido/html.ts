import {
  attr,
  tag,
  cls,
  parseHtmlBytes as document,
  createHtmlReaders,
  type HtmlNode as Node,
} from '../../parsing/html.js';
import { SourceError } from '../../sources/transport.js';
import { HOME } from './definition.js';
export { attr, tag, cls, document };
export type { Node };
export const fail = (code: string): never => {
  throw new SourceError('policy', code);
};
export function hidden(n: Node): boolean {
  for (let p: Node | null = n; p; p = p.parent)
    if (
      ['script', 'style', 'template', 'noscript'].some((t) => tag(p!, t)) ||
      attr(p, 'hidden') !== undefined ||
      attr(p, 'aria-hidden')?.toLowerCase() === 'true' ||
      /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\s*(?:!important)?\s*(?:;|$)/i.test(
        attr(p, 'style') ?? '',
      )
    )
      return true;
  return false;
}
// Responsive desktop/mobile copies remain readable and are checked independently.
export const { find, text, clean, one } = createHtmlReaders({
  hidden,
  isBlock: (n) => 'name' in n && /^(p|div|section|article|li|ul|ol|tr|td|th|h[1-6])$/.test(n.name),
  fail,
});
export function official(input: string, base = HOME): URL {
  let u: URL;
  try {
    u = new URL(input, base);
  } catch {
    return fail('invalid-official-url');
  }
  if (
    u.protocol !== 'https:' ||
    u.hostname !== 'www.lido-berlin.de' ||
    u.port ||
    u.username ||
    u.password ||
    u.hash
  )
    fail('unsafe-official-url');
  return u;
}
export function detailURL(input: string): string {
  const u = official(input);
  if (!/^\/events\/[^/]+$/.test(u.pathname) || u.search) fail('invalid-detail-route');
  return u.href;
}
export function selectorURL(input: string): string {
  const u = official(input);
  if (u.pathname !== '/') fail('invalid-selector-route');
  const entries = [...u.searchParams];
  if (entries.length === 2 && u.searchParams.has('month') && u.searchParams.has('year')) {
    if (
      !/^(?:[1-9]|1[0-2])$/.test(u.searchParams.get('month')!) ||
      !/^\d{4}$/.test(u.searchParams.get('year')!)
    )
      fail('invalid-month-selector');
    return HOME + `?month=${u.searchParams.get('month')}&year=${u.searchParams.get('year')}`;
  }
  if (
    entries.length === 1 &&
    u.searchParams.has('coming') &&
    /^\d{4}-\d{2}-01$/.test(u.searchParams.get('coming')!)
  )
    return HOME + '?coming=' + u.searchParams.get('coming');
  if (!entries.length) return HOME;
  return fail('unknown-selector-query');
}
export function ticketURL(input: string): string {
  let u: URL;
  try {
    u = new URL(input);
  } catch {
    return fail('invalid-ticket-url');
  }
  if (
    !['http:', 'https:'].includes(u.protocol) ||
    u.username ||
    u.password ||
    u.hash ||
    [...u.searchParams.keys()].some((k) =>
      /^(token|access_token|api.?key|authorization|password|secret|signature)$/i.test(k),
    )
  )
    fail('unsafe-ticket-url');
  return u.href;
}
export function eventimPerformance(input: string): string | null {
  const u = new URL(ticketURL(input));
  if (!['eventim.de', 'www.eventim.de'].includes(u.hostname) || u.protocol !== 'https:' || u.port)
    return null;
  if (
    [...u.searchParams.keys()].some(
      (k) =>
        ![
          'affiliate',
          'utm_campaign',
          'utm_source',
          'utm_medium',
          'utm_content',
          'utm_term',
        ].includes(k),
    )
  )
    return null;
  return /^\/(?:noapp\/)?event\/[^/]+-([1-9]\d*)\/$/.exec(u.pathname)?.[1] ?? null;
}
