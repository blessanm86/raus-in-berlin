import {
  attr,
  tag,
  cls,
  parseHtmlBytes as document,
  createHtmlReaders,
  type HtmlNode as Node,
} from '../../parsing/html.js';
export { attr, tag, cls, document };
export type { Node };
import { SourceError } from '../../sources/transport.js';
import { HOME } from './definition.js';
import { officialUrl } from '../../parsing/official-url.js';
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
export const { find, text, clean, one } = createHtmlReaders({
  hidden,
  isBlock: (n) => 'name' in n && /^(p|div|section|article|li|ul|ol|tr|td|th|h[1-6])$/.test(n.name),
  fail,
});
export function official(input: string, base = HOME): URL {
  return officialUrl(input, base);
}
