import { parseDocument } from 'htmlparser2';

// Evidence locators are not a CSS API. Match the recorded excerpt and recognizable
// ID/class/attribute fragments; never run a parser or interpret arbitrary code.
export function inspectFailureCapture(
  bytes: Uint8Array,
  hints: { locator: string; excerpt: string | null }[],
) {
  let raw: string;
  try {
    raw = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return { format: 'binary' as const };
  }
  if (raw.includes('\0')) return { format: 'binary' as const };
  const sample = raw.slice(0, 512 * 1024);
  const truncated = raw.length > sample.length;
  const preview = sample.slice(0, 512);
  if (!/^\s*<(?:!|\?|[a-z])/i.test(sample)) {
    return {
      format: 'text' as const,
      truncated,
      preview,
      text: sample.replace(/\s+/g, ' ').trim(),
    };
  }

  const document = parseDocument(sample, { withStartIndices: true, withEndIndices: true });
  const selectors = [
    ...new Set(
      hints.flatMap(({ locator }) =>
        [...locator.matchAll(/(?:[#.][\w-]+|\[[\w:-]+(?:=["']?[^\]"']+["']?)?\])/g)].map(
          (m) => m[0],
        ),
      ),
    ),
  ]
    .slice(0, 16)
    .map((hint) => ({ hint, attribute: /^\[([^=\]]+)(?:=["']?([^\]"']+)["']?)?\]$/.exec(hint) }));
  const structure = new Map<string, number>();
  const snippets = new Map<string, { hint: string; html: string }>();
  const text: string[] = [];
  const pending = document.children.map((node) => ({ node, parent: '', hidden: false })).reverse();
  while (pending.length) {
    const { node, parent, hidden } = pending.pop()!;
    if ('attribs' in node) {
      const classes = node.attribs.class?.trim().split(/\s+/).filter(Boolean) ?? [];
      const path =
        `${parent}/${node.name}${classes.length ? '.' + classes.slice(0, 8).sort().join('.') : ''}`.slice(
          0,
          160,
        );
      structure.set(path, (structure.get(path) ?? 0) + 1);
      const start = node.startIndex!;
      for (const { hint, attribute } of selectors) {
        if (snippets.size >= 4) break;
        if (snippets.has(hint)) continue;
        const [, attr, value] = attribute ?? [];
        const matches =
          hint[0] === '#'
            ? node.attribs.id === hint.slice(1)
            : hint[0] === '.'
              ? classes.includes(hint.slice(1))
              : attr &&
                Object.hasOwn(node.attribs, attr) &&
                (value === undefined || node.attribs[attr] === value);
        if (matches)
          snippets.set(hint, {
            hint,
            html: sample.slice(
              Math.max(0, start - 120),
              Math.min(start + 640, (node.endIndex ?? start) + 121),
            ),
          });
      }
      const hideChildren = hidden || node.name === 'script' || node.name === 'style';
      for (let i = node.children.length - 1; i >= 0; i--)
        pending.push({ node: node.children[i]!, parent: node.name, hidden: hideChildren });
    } else if (node.type === 'text' && !hidden) text.push(node.data);
  }
  for (const { excerpt } of hints) {
    if (snippets.size >= 4) break;
    const at = excerpt ? sample.indexOf(excerpt) : -1;
    if (at >= 0 && !snippets.has(excerpt!))
      snippets.set(excerpt!, {
        hint: excerpt!,
        html: sample.slice(Math.max(0, at - 120), at + 640),
      });
  }
  return {
    format: 'html' as const,
    truncated,
    preview,
    structure,
    text: text.join(' ').replace(/\s+/g, ' ').trim(),
    snippets: [...snippets.values()],
  };
}
