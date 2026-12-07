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
import { HOME } from './definition.js';
export const fail = (code: string): never => {
  throw new SourceError('policy', code);
};
export function hidden(n: Node): boolean {
  for (let v: Node | null = n; v; v = v.parent)
    if (
      ['script', 'style', 'template', 'noscript'].some((t) => tag(v!, t)) ||
      attr(v, 'hidden') !== undefined ||
      attr(v, 'aria-hidden') === 'true' ||
      /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\s*(?:!important)?\s*(?:;|$)/i.test(
        attr(v, 'style') ?? '',
      )
    )
      return true;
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
  isBlock: (n) => 'name' in n && /^(p|div|article|section|h[1-6]|li)$/.test(n.name),
  fail,
});
export function official(input: string, base = HOME): URL {
  let u: URL;
  try {
    u = new URL(input, base);
  } catch {
    return fail('invalid-official-url');
  }
  if (u.origin !== new URL(HOME).origin || u.username || u.password || u.hash)
    fail('unsafe-official-url');
  return u;
}
export function detailURL(input: string, base = HOME): string {
  const u = official(input, base);
  if (!/^\/events\/[a-z0-9][a-z0-9-]*$/.test(u.pathname) || u.search) fail('unexpected-detail-url');
  return u.href;
}
export function ticketURL(input: string): string {
  let u: URL;
  try {
    u = new URL(input);
  } catch {
    return fail('invalid-ticket-url');
  }
  if (
    !['https:', 'http:'].includes(u.protocol) ||
    u.username ||
    u.password ||
    [...u.searchParams.keys()].some((k) =>
      /token|password|secret|signature|api.?key|authorization/i.test(k),
    )
  )
    fail('unsafe-ticket-url');
  return u.href;
}
export function civilTime(date: string, time: string | null, raw: string): EventTime {
  const base = {
    localDate: date,
    localTime: time,
    timezone: 'Europe/Berlin' as const,
    rawText: raw,
    interpretation:
      'Explicit Astra selected civil date and labelled time; metadata UTC suffix is known wrong, Berlin wall time retained',
  };
  if (time === null)
    return EventTimeSchema.parse({ ...base, resolution: 'date_only', instant: null, offset: null });
  if (date.startsWith('0021-'))
    return EventTimeSchema.parse({
      ...base,
      interpretation:
        'Astra literal source year0021 anomaly; no guessed modern year or trusted historical sorting offset',
      resolution: 'unresolved',
      instant: null,
      offset: null,
    });
  return EventTimeSchema.parse({ ...base, ...resolveLegacyBerlinTime(date, time) });
}
