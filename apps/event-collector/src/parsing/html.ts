import { parseDocument } from 'htmlparser2';
import { innerText, textContent } from 'domutils';

export type HtmlNode =
  ReturnType<typeof parseDocument> | ReturnType<typeof parseDocument>['children'][number];

export const attr = (node: HtmlNode, key: string) =>
  'attribs' in node ? node.attribs[key] : undefined;
export const tag = (node: HtmlNode, name: string) => 'name' in node && node.name === name;
export const cls = (node: HtmlNode, name: string) =>
  (attr(node, 'class') ?? '').split(/\s+/).includes(name);

export const parseHtml = (html: string): ReturnType<typeof parseDocument> =>
  parseDocument(html, { decodeEntities: true });
export const cleanText = (text: string) => text.replace(/\s+/g, ' ').trim();
export const decodeEntities = (text: string) =>
  textContent(parseHtml(text.replaceAll('<', '&lt;').replaceAll('>', '&gt;')));

/** Decode original bytes strictly; callers retain source-specific parse/error handling. */
export const parseHtmlBytes = (body: Uint8Array): HtmlNode =>
  parseHtml(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(body));

export function findNodes(
  node: HtmlNode,
  test: (node: HtmlNode) => boolean,
  hidden?: (node: HtmlNode) => boolean,
): HtmlNode[] {
  if (hidden?.(node)) return [];
  return [
    ...(test(node) ? [node] : []),
    ...('children' in node ? node.children.flatMap((child) => findNodes(child, test, hidden)) : []),
  ];
}

/** Raw script/text data, unlike visible text. Callers select the appropriate nodes first. */
export function rawNodeText(node: HtmlNode): string {
  return 'data' in node
    ? node.data
    : 'children' in node
      ? node.children.map(rawNodeText).join('')
      : '';
}

/** Traversal mechanics only: visibility, block boundaries and rejection codes belong to the provider. */
export function createHtmlReaders(policy: {
  hidden: (node: HtmlNode) => boolean;
  isBlock: (node: HtmlNode) => boolean;
  fail?: (code: string) => never;
}) {
  const find = (node: HtmlNode, test: (node: HtmlNode) => boolean, includeHidden = false) =>
    findNodes(node, test, includeHidden ? undefined : policy.hidden);
  function text(node: HtmlNode): string {
    if (policy.hidden(node)) return '';
    if (tag(node, 'br')) return ' ';
    const value = 'children' in node ? node.children.map(text).join('') : innerText(node);
    return policy.isBlock(node) ? ` ${value} ` : value;
  }
  const clean = (node: HtmlNode) => cleanText(text(node));
  function one(node: HtmlNode, test: (node: HtmlNode) => boolean, code: string): HtmlNode {
    const matches = find(node, test);
    if (matches.length !== 1) {
      if (policy.fail) return policy.fail(code);
      throw new Error(code);
    }
    return matches[0]!;
  }
  return { find, text, clean, one };
}
