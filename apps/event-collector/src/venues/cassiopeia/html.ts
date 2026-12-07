import {
  attr,
  tag,
  cls,
  createHtmlReaders,
  parseHtmlBytes as document,
  type HtmlNode as Node,
} from '../../parsing/html.js';
import { SourceError } from '../../sources/transport.js';
import { HOME, hosts } from './definition.js';
export const fail = (code: string): never => {
  throw new SourceError('policy', code);
};
export function hidden(n: Node): boolean {
  for (let node: Node | null = n; node; node = node.parent) {
    if (
      ['script', 'style', 'template', 'noscript'].some((name) => tag(node!, name)) ||
      attr(node, 'hidden') !== undefined ||
      attr(node, 'aria-hidden')?.toLowerCase() === 'true' ||
      cls(node, 'w-condition-invisible') ||
      cls(node, 'd-none') ||
      /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\s*(?:!important)?\s*(?:;|$)/i.test(
        attr(node, 'style') ?? '',
      )
    )
      return true;
  }
  return false;
}
export { attr, tag, cls, document, type Node };
export const { find, text, clean, one } = createHtmlReaders({
  hidden,
  isBlock: (n) => 'name' in n && /^(p|div|section|article|li|ul|ol|h[1-6])$/.test(n.name),
  fail,
});
export function official(input: string, base = HOME): URL {
  let url: URL;
  try {
    url = new URL(input, base);
  } catch {
    return fail('invalid-official-url');
  }
  if (
    !['https:', 'http:'].includes(url.protocol) ||
    !hosts.includes(url.hostname) ||
    url.port ||
    url.username ||
    url.password ||
    [...url.searchParams.keys()].some((k) =>
      /^(token|access_token|api.?key|authorization|password|secret|signature)$/i.test(k),
    )
  )
    fail('unsafe-official-url');
  if (url.hash) fail('unexpected-identity-fragment');
  return url;
}
export function detailURL(input: string, base = HOME): string {
  const url = official(input, base);
  if (!/^\/event\/[^/]+\/?$/.test(url.pathname)) fail('unexpected-detail-url');
  return url.href;
}
export function safeTicket(input: string): string {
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
      /token|secret|password|signature|api.?key|authorization/i.test(k),
    )
  )
    fail('unsafe-ticket-url');
  return url.href;
}
export function visibleFlags(n: Node): string[] {
  const flags = find(n, (node) => cls(node, 'flag-wrapper'))
    .flatMap((wrapper) => find(wrapper, (node) => cls(node, 'sold-out')))
    .map(clean);
  if (flags.some((value) => !['Cancelled', 'Sold-Out'].includes(value)))
    fail('unrecognized-visible-status');
  return [...new Set(flags)].sort();
}
