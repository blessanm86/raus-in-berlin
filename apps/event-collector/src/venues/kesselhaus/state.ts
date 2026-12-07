import { parseHtml } from '../../parsing/html.js';
import { findAll, textContent } from 'domutils';
import { z } from 'zod';
import { SourceError } from '../../sources/transport.js';
import { CALENDAR } from './definition.js';
export const fail = (code: string): never => {
  throw new SourceError('policy', code);
};
export const object = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : fail('invalid-state-object');
export const CopySchema = z.object({
  stamp: z.string().min(1),
  meta: z.object({
    base: z.string().min(1),
    de: z.string().min(1).optional(),
    en: z.string().min(1).optional(),
  }),
  body: z.object({ de: z.string().min(1).optional(), en: z.string().min(1).optional() }).optional(),
});
export type State = Record<string, unknown>;
export function decode(html: string): { state: State; document: ReturnType<typeof parseHtml> } {
  const document = parseHtml(html);
  const scripts = findAll(
    (n) => n.type === 'script' && n.attribs.id === 'serverApp-state',
    document.children,
  );
  if (scripts.length !== 1) fail('missing-or-duplicate-state-script');
  const escapes: Record<string, string> = {
    '&a;': '&',
    '&q;': '"',
    '&s;': "'",
    '&l;': '<',
    '&g;': '>',
  };
  let value: unknown;
  try {
    value = JSON.parse(textContent(scripts[0]!).replace(/&[aqslg];/g, (key) => escapes[key]!));
  } catch {
    fail('invalid-angular-state');
  }
  return { state: object(value), document };
}
/** Native path namespace is observed, never hardcoded to one build's store identifier. */
export function entry(state: State, suffix: string): { key: string; value: unknown } | null {
  const keys = Object.keys(state).filter((key) => key.endsWith(suffix));
  if (keys.length > 1) fail('ambiguous-state-key');
  return keys.length ? { key: keys[0]!, value: state[keys[0]!] } : null;
}
export function occurrence(state: State, id: string, requireBody: boolean | 'detail') {
  const current = entry(state, `/events//${id}/copy/current`);
  if (!current) return null;
  const parsed = CopySchema.safeParse(current.value);
  if (!parsed.success) return null;
  const copy = parsed.data,
    prefix = current.key.slice(0, -'/copy/current'.length);
  // Prefer a published German pointer; English is eligible only when German is absent.
  // A dangling preferred pointer never falls through to another language or neighboring revision.
  const language = copy.meta.de !== undefined ? 'de' : copy.meta.en !== undefined ? 'en' : null;
  if (!language) return null;
  const metadataPath = `${prefix}/meta:${language}/${copy.meta[language]}`;
  const bodyRevision = copy.body?.[language];
  const bodyPath = bodyRevision ? `${prefix}/body:${language}/${bodyRevision}` : null;
  const base = state[`${prefix}/meta:base/${copy.meta.base}`],
    localized = state[metadataPath];
  const body = bodyPath ? state[bodyPath] : undefined;
  if (!base || !localized || (requireBody && !body && (requireBody !== 'detail' || !!bodyRevision)))
    return null;
  return {
    id,
    copy,
    prefix,
    base: object(base),
    localized: object(localized),
    language: language as 'de' | 'en',
    metadataPath,
    bodyPath,
    body: body === undefined ? undefined : object(body),
    state,
  };
}
export type NativeOccurrence = NonNullable<ReturnType<typeof occurrence>>;
export function term(state: State, id: string): string | null {
  const copy = entry(state, `${id}/copy/current`);
  if (!copy) return null;
  const de = object(object(copy.value).meta).de;
  if (typeof de !== 'string') return null;
  const value = entry(state, `${id}/meta:de/${de}`);
  if (!value) return null;
  const title = object(value.value).title;
  return typeof title === 'string' && title.trim() ? title : null;
}
export function navigation(document: ReturnType<typeof parseHtml>): string[] {
  const anchors = findAll(
    (n) => n.type === 'tag' && n.name === 'a' && !!n.attribs.href,
    document.children,
  );
  const months = new Set<string>();
  for (const anchor of anchors) {
    if (!('attribs' in anchor)) continue;
    let disabled = false;
    for (let node: typeof anchor | typeof anchor.parent = anchor; node; node = node.parent) {
      if (
        'attribs' in node &&
        (node.attribs['aria-disabled'] === 'true' ||
          node.attribs.disabled !== undefined ||
          /(?:^|\s)(?:disabled|mat-button-disabled)(?:\s|$)/.test(node.attribs.class ?? ''))
      )
        disabled = true;
    }
    if (
      disabled ||
      findAll(
        (n) =>
          'attribs' in n &&
          /(?:^|\s)(?:disabled|mat-button-disabled)(?:\s|$)/.test(n.attribs.class ?? ''),
        'children' in anchor ? anchor.children : [],
      ).length
    )
      continue;
    let url: URL;
    try {
      url = new URL(anchor.attribs.href!, CALENDAR);
    } catch {
      continue;
    }
    if (
      url.origin !== new URL(CALENDAR).origin ||
      url.pathname !== '/de/calendar' ||
      !url.searchParams.has('part')
    )
      continue;
    if (
      url.searchParams.getAll('part').length !== 1 ||
      url.hash ||
      url.username ||
      url.password ||
      [...url.searchParams.keys()].some((k) => k !== 'part') ||
      !/^\d{4}-(?:0[1-9]|1[012])$/.test(url.searchParams.get('part')!)
    )
      fail('invalid-month-navigation');
    months.add(url.searchParams.get('part')!);
  }
  if (!months.size) fail('missing-month-navigation');
  return [...months].sort();
}
/** Reviewed year selector + twelve-month selector contract; October 2002 is the official published archive floor. */
export function closure(parts: string[]): string[] {
  const years = [...new Set(parts.map((p) => Number(p.slice(0, 4))))].sort((a, b) => a - b);
  if (
    years[0] !== 2002 ||
    years.length > 100 ||
    years.some((y, i) => i > 0 && y !== years[i - 1]! + 1)
  )
    fail('incomplete-year-navigation');
  const counts = years.map((y) => new Set(parts.filter((p) => Number(p.slice(0, 4)) === y)).size);
  const selected = years.filter((_, i) => counts[i]! > 1);
  if (selected.length !== 1) fail('changed-year-month-selector');
  const selectedParts = parts.filter((p) => Number(p.slice(0, 4)) === selected[0]);
  const allowed =
    selected[0] === 2002
      ? ['2002-10', '2002-11', '2002-12']
      : Array.from({ length: 12 }, (_, i) => `${selected[0]}-${String(i + 1).padStart(2, '0')}`);
  if (
    JSON.stringify([...new Set(selectedParts)].sort()) !== JSON.stringify(allowed) ||
    counts.some((n, i) => years[i] !== selected[0] && n !== 1)
  )
    fail('changed-year-month-selector');
  return years
    .flatMap((y) => Array.from({ length: 12 }, (_, i) => `${y}-${String(i + 1).padStart(2, '0')}`))
    .filter((p) => p >= '2002-10');
}

/** Literal rendered occurrence links corroborate the client publication rule; inactive visible rows are contradictory. */
export function renderedIds(document: ReturnType<typeof parseHtml>): Set<string> {
  const result = new Set<string>();
  for (const node of findAll(
    (n) => n.type === 'tag' && n.name === 'a' && !!n.attribs.href,
    document.children,
  )) {
    if (!('attribs' in node)) continue;
    let hidden = false;
    for (
      let ancestor: typeof node | typeof node.parent = node;
      ancestor;
      ancestor = ancestor.parent
    ) {
      if (
        'attribs' in ancestor &&
        (ancestor.attribs.hidden !== undefined ||
          ancestor.attribs['aria-hidden'] === 'true' ||
          /display\s*:\s*none|visibility\s*:\s*hidden/i.test(ancestor.attribs.style ?? ''))
      )
        hidden = true;
    }
    if (hidden) continue;
    let url: URL;
    try {
      url = new URL(node.attribs.href!, CALENDAR);
    } catch {
      continue;
    }
    const id = /^\/de\/calendar\/([A-Za-z0-9_-]+)$/.exec(url.pathname)?.[1];
    if (id && url.origin === new URL(CALENDAR).origin) result.add(id);
  }
  return result;
}
