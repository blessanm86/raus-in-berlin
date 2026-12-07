import { sha256 as hash } from '../../parsing/primitives.js';
import {
  attr,
  tag,
  cls,
  createHtmlReaders,
  parseHtmlBytes as document,
  type HtmlNode as Node,
} from '../../parsing/html.js';
import { resolveLegacyBerlinTime, EventTimeSchema, type EventTime } from '@raus-in-berlin/events';
import { SourceError } from '../../sources/transport.js';
import { officialUrl } from '../../parsing/official-url.js';
export { hash };
export const fail = (code: string): never => {
  throw new SourceError('policy', code);
};
/** Responsive breakpoints do not erase selected-copy evidence; explicit hidden/template/script content does. */
export function hidden(n: Node): boolean {
  for (let current: Node | null = n; current; current = current.parent) {
    if (
      ['script', 'style', 'template', 'noscript'].some((t) => tag(current!, t)) ||
      attr(current, 'hidden') !== undefined ||
      attr(current, 'aria-hidden')?.toLowerCase() === 'true' ||
      cls(current, 'hide') ||
      cls(current, 'd-none') ||
      /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\s*(?:!important)?\s*(?:;|$)/i.test(
        attr(current, 'style') ?? '',
      )
    )
      return true;
  }
  return false;
}
export { attr, tag, cls, document, type Node };
export const {
  find: nodes,
  text,
  clean,
  one,
} = createHtmlReaders({
  hidden,
  isBlock: (n) => 'name' in n && /^(p|div|section|article|li|ul|ol|h[1-6]|strong)$/.test(n.name),
  fail,
});
export function official(input: string, base: string): URL {
  return officialUrl(input, base, [
    'https://pfefferberg-theater.de',
    'https://www.pfefferberg-theater.de',
  ]);
}
export function occurrenceURL(input: string, entry: string): { url: string; id: string } {
  const url = official(input, entry);
  const base = new URL(entry);
  if (
    !url.pathname.startsWith(base.pathname) ||
    !/^[^/]+\/$/.test(url.pathname.slice(base.pathname.length)) ||
    url.searchParams.size !== 1 ||
    url.searchParams.getAll('eventdate_id').length !== 1
  )
    fail('invalid-occurrence-url');
  const id = url.searchParams.get('eventdate_id')!;
  if (!/^[1-9]\d*$/.test(id)) fail('invalid-occurrence-id');
  return { url: url.href, id };
}
export function ticketURL(input: string): string {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return fail('invalid-ticket-url');
  }
  if (
    !['https:', 'http:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    [...url.searchParams.keys()].some((k) =>
      /token|password|secret|signature|api.?key|authorization/i.test(k),
    ) ||
    /access_token|signature|secret/i.test(url.hash)
  )
    fail('unsafe-ticket-url');
  return url.href;
}
export function civilTime(date: string, time: string | null, raw: string): EventTime {
  const base = {
    localDate: date,
    localTime: time,
    timezone: 'Europe/Berlin' as const,
    rawText: raw,
    interpretation: 'Explicit Pfefferberg selected civil date/time; Berlin DST ambiguity retained',
  };
  if (time === null)
    return EventTimeSchema.parse({ ...base, resolution: 'date_only', instant: null, offset: null });
  return EventTimeSchema.parse({ ...base, ...resolveLegacyBerlinTime(date, time) });
}
