import { sha256 as hash } from '../../parsing/primitives.js';
import {
  EventTimeSchema,
  LocalDateSchema,
  SourceOccurrenceSchema,
  type EvidenceRef,
  type SourceOccurrence,
  type SourceDefinition,
} from '@raus-in-berlin/events';
import {
  attr,
  cls,
  nodes,
  one,
  tag,
  clean,
  detailURL,
  ticketURL,
  civilTime,
  fail,
  hidden,
  type Node,
} from './html.js';
import { changes, type OwnAnnouncement } from './changes.js';
import { dateParts, dateToken } from './change-dates.js';
import { annotations, uncertainText } from './change-text.js';
export { hash };
export const payload = (o: SourceOccurrence) =>
  hash(
    JSON.stringify({
      facts: { ...o.facts, notices: o.facts.notices.map(({ evidence, ...n }) => n) },
      tickets: [...o.ticketUrls].sort(),
    }),
  );
const same = (v: string) => v.normalize('NFKC').replace(/\s+/g, ' ').trim();
/** Encoded presentation tokens only; never parse raw HTML or rescan decoded output. */
const titleEscapes: Readonly<Record<string, string>> = {
  '&amp;': '&',
  '&quot;': '"',
  '&#39;': "'",
  '&lt;': '<',
  '&gt;': '>',
};
const inlineName = 'small|strong|sub|sup|em|b|i|u|s';
const reservedPresentation = new RegExp(`^/?(?:${inlineName}|br)(?=$|[ \t\r\n\f/&>])`);
const inlinePresentation = new RegExp(`^(/?)(${inlineName})$`);
export function structuredTitle(value: string): string | null {
  const tokens = /&(?:amp|quot|lt|gt);|&#39;/g,
    stack: string[] = [],
    output: string[] = [];
  let last = 0,
    pairs = 0,
    match: RegExpExecArray | null;
  while ((match = tokens.exec(value)) !== null) {
    output.push(value.slice(last, match.index));
    const token = match[0];
    if (token === '&lt;') {
      const begin = match.index + 4,
        prefix = value.slice(begin, begin + 256).toLowerCase();
      if (reservedPresentation.test(prefix)) {
        const end = value.indexOf('&gt;', begin);
        if (end < 0 || end - begin > 256) return null;
        const inside = value.slice(begin, end),
          lower = inside.toLowerCase();
        if (/^br[ \t]{0,8}\/?$/.test(lower)) output.push(' ');
        else {
          const tag = inlinePresentation.exec(lower);
          if (!tag) return null;
          if (tag[1]) {
            if (stack.pop() !== tag[2]) return null;
          } else {
            if (stack.length >= 4 || ++pairs > 16) return null;
            stack.push(tag[2]!);
          }
        }
        last = end + 4;
        tokens.lastIndex = last;
        continue;
      }
    }
    output.push(titleEscapes[token]!);
    last = tokens.lastIndex;
  }
  if (stack.length) return null;
  output.push(value.slice(last));
  return output.join('');
}
export type Status = 'cancelled' | 'sold_out' | 'relocation' | 'date_change' | null;
export interface Card {
  url: string;
  title: string;
  subtitle: string;
  date: string | null;
  show: string | null;
  doors: string | null;
  status: Status;
  statusText: string | null;
  labels: string[];
  evidence: EvidenceRef[];
  rawDateText?: string | undefined;
  rawShowText?: string | undefined;
  rawDoorsText?: string | undefined;
  sortingConflict: { sortingDate: string; visibleDateText: string } | null;
}
function status(n: Node): { status: Status; statusText: string | null } {
  const all = nodes(n, (v) => cls(v, 'event__status'))
    .map(clean)
    .filter(Boolean);
  if (all.length > 1) fail('ambiguous-event-status');
  const label = all[0] ?? null;
  const state: Record<string, Status> = {
    cancelled: 'cancelled',
    abgesagt: 'cancelled',
    'sold out': 'sold_out',
    ausverkauft: 'sold_out',
    'new venue': 'relocation',
    verlegt: 'relocation',
    verschoben: 'date_change',
    postponed: 'date_change',
  };
  if (label && !Object.hasOwn(state, label.toLowerCase())) fail('unrecognized-event-status');
  return { status: label ? state[label.toLowerCase()]! : null, statusText: label };
}
export function time(n: Node, kind: 'doors' | 'start'): string | null {
  const all = nodes(n, (v) => cls(v, `event__time--${kind}`));
  if (!all.length) return null;
  if (all.length !== 1) fail('ambiguous-labelled-time');
  const label = clean(one(all[0]!, (v) => cls(v, 'event__time-label'), 'missing-time-label'));
  if (!(kind === 'doors' ? ['Doors', 'Einlass'] : ['Start']).includes(label))
    fail('unexpected-time-label');
  const value = clean(one(all[0]!, (v) => cls(v, 'event__time-value'), 'missing-time-value'));
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) fail('invalid-labelled-time');
  return value;
}
function visibleDate(n: Node, date: string | null) {
  const values = nodes(n, (v) => cls(v, 'event__date--full')).map(clean);
  if (values.length > 1) fail('ambiguous-visible-date');
  if (values.length && date !== null) {
    const m = /^(\d{2})\.(\d{2})\.(\d{2})$/.exec(values[0]!);
    if (
      !m ||
      `${m[1]}.${m[2]}.${m[3]}` !== `${date.slice(8)}.${date.slice(5, 7)}.${date.slice(2, 4)}`
    )
      fail('selected-visible-date-mismatch');
  }
}
/** Retain a narrowly corroboratable historical midnight conflict; never infer a rollover instant. */
function midnightDate(
  n: Node,
  sortingDate: string,
  raw: string,
  show: string | null,
  doors: string | null,
  referenceTime?: string,
): string | null {
  const values = nodes(n, (v) => cls(v, 'event__date--full')).map(clean);
  if (
    values.length !== 1 ||
    show !== '00:00' ||
    doors !== null ||
    !/^\d{4}-\d{2}-\d{2} 00:00:00 [+-]\d{4}$/.test(raw) ||
    !referenceTime ||
    !Number.isFinite(Date.parse(referenceTime))
  )
    return null;
  const match = /^(\d{2})\.(\d{2})\.(\d{2})$/.exec(values[0]!);
  if (!match) return null;
  const year = Number(sortingDate.slice(0, 4)),
    day = new Intl.DateTimeFormat('sv-SE', {
      timeZone: 'Europe/Berlin',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date(referenceTime));
  const dates = [year - 1, year, year + 1]
    .filter((y) => y >= 0 && y <= 9999 && String(y).padStart(4, '0').slice(-2) === match[3])
    .map((y) => `${String(y).padStart(4, '0')}-${match[2]}-${match[1]}`)
    .filter((d) => LocalDateSchema.safeParse(d).success);
  const candidates = dates.filter(
    (d) =>
      d < day &&
      new Date(Date.parse(d + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10) === sortingDate,
  );
  return candidates.length === 1 ? candidates[0]! : null;
}
/** Explicit optional-caption shell observed in both selected header and archived preview. */
function absentCaption(n: Node): boolean {
  if (!(
    (tag(n, 'article') && cls(n, 'event--preview')) ||
    (tag(n, 'header') && cls(n, 'event--header'))
  ))
    return false;
  if (nodes(n, (v) => cls(v, 'event__subtitle'), true).length !== 0) return false;
  const top =
    'children' in n ? n.children.filter((c) => !(c.type === 'text' && /^\s*$/.test(c.data))) : [];
  const allowed = tag(n, 'article')
    ? ['event__border', 'event__status', 'event__left-col', 'event__middle-col']
    : [
        'event__overlay',
        'animation',
        'event__border',
        'event__status',
        'event__left-col',
        'event__middle-col',
        'event__right-col',
        'share',
      ];
  const classes = top.map((c) => allowed.filter((name) => cls(c, name)));
  if (
    top.some((c, i) => !tag(c, 'div') || hidden(c) || classes[i]!.length !== 1) ||
    new Set(classes.flat()).size !== top.length
  )
    return false;
  if (
    !['event__border', 'event__left-col', 'event__middle-col'].every((name) =>
      classes.flat().includes(name),
    )
  )
    return false;
  const middle = nodes(n, (v) => cls(v, 'event__middle-col'), true);
  if (middle.length !== 1 || !tag(middle[0]!, 'div') || hidden(middle[0]!)) return false;
  const children =
    'children' in middle[0]!
      ? middle[0]!.children.filter((c) => !(c.type === 'text' && /^\s*$/.test(c.data)))
      : [];
  return (
    children.length === 2 &&
    tag(children[0]!, 'div') &&
    cls(children[0]!, 'event__kind') &&
    tag(children[1]!, 'h1') &&
    cls(children[1]!, 'event__title')
  );
}
export function parseCard(
  n: Node,
  evidence: EvidenceRef,
  referenceTime?: string,
  allowUntitledListing = false,
): Card {
  const titleNode = one(n, (v) => cls(v, 'event__title'), 'missing-event-title');
  const link = one(
    titleNode,
    (v) => tag(v, 'a') && cls(v, 'event__title-link'),
    'missing-event-identity',
  );
  const url = detailURL(attr(link, 'href') ?? '', evidence.url);
  const title = clean(titleNode);
  if (!title && !allowUntitledListing) fail('empty-event-title');
  const raw = attr(n, 'data-realdate');
  let date: string | null = null;
  if (raw) {
    const match = /^(\d{4}-\d{2}-\d{2}) \d{2}:\d{2}:\d{2} [+-]\d{4}$/.exec(raw);
    if (!match) fail('invalid-card-sorting-date');
    date = LocalDateSchema.parse(match![1]);
  }
  const show = time(n, 'start'),
    doors = time(n, 'doors');
  let sortingConflict: Card['sortingConflict'] = null;
  if (date !== null && raw !== undefined) {
    const literal = midnightDate(n, date, raw, show, doors, referenceTime);
    if (literal !== null) {
      sortingConflict = {
        sortingDate: date,
        visibleDateText: clean(
          one(n, (v) => cls(v, 'event__date--full'), 'missing-visible-midnight-date'),
        ),
      };
      date = literal;
    }
  }
  visibleDate(n, date);
  const subtitles = nodes(n, (v) => cls(v, 'event__subtitle'));
  if (subtitles.length > 1 || (subtitles.length === 0 && !absentCaption(n)))
    fail('missing-event-subtitle');
  const kinds = nodes(n, (v) => cls(v, 'event__kind'));
  if (kinds.length !== 1) fail('missing-event-kind');
  const labels = [clean(kinds[0]!)].filter(Boolean);
  return {
    url,
    title,
    subtitle: subtitles.length ? clean(subtitles[0]!) : '',
    date,
    show,
    doors,
    ...status(n),
    labels,
    evidence: [evidence],
    sortingConflict,
    rawDateText: nodes(n, (v) => cls(v, 'event__date--full')).map(clean)[0],
    rawShowText: nodes(n, (v) => cls(v, 'event__time--start')).map(clean)[0],
    rawDoorsText: nodes(n, (v) => cls(v, 'event__time--doors')).map(clean)[0],
  };
}
export function compatible(a: Card, b: Card): boolean {
  return (
    a.url === b.url &&
    same(a.title) === same(b.title) &&
    (a.date === null || b.date === null || a.date === b.date) &&
    a.show === b.show &&
    a.doors === b.doors &&
    a.status === b.status &&
    same(a.subtitle) === same(b.subtitle)
  );
}
/** Source-proven explicit no-description section; unknown/hidden content is not an empty marker. */
function emptyDetail(doc: Node): boolean {
  const sections = nodes(doc, (n) => cls(n, 'detail'), true);
  const content = (n: Node): Node[] =>
    'children' in n ? n.children.filter((c) => !(c.type === 'text' && /^\s*$/.test(c.data))) : [];
  const section = sections[0];
  if (sections.length !== 1 || !section || hidden(section) || !tag(section, 'div')) return false;
  const children = content(section),
    links = children[0];
  return (
    children.length === 1 &&
    !!links &&
    tag(links, 'div') &&
    cls(links, 'detail__links') &&
    !hidden(links) &&
    content(links).length === 0
  );
}
/** Dedicated notice or own leading announcement only; later biography and tour tails are excluded. */
function ownAnnouncement(
  dedicated: Node[],
  gig: Node[],
  selected: Card,
  date: string,
): OwnAnnouncement | undefined {
  if (
    selected.status !== 'relocation' &&
    !/\b(?:HOCHVERLEGT|VERLEGT)\s+(?:VOM|AUS DEM|AUS DER)\b/i.test(selected.subtitle)
  )
    return undefined;
  const own = (value: string) => {
    const generic = /^(?:ACHTUNG[:!]\s*)?(?:DAS KONZERT|DIE SHOW)\s+(?:WIRD|WURDE)\b/i.test(value);
    const named = /^(?:DAS KONZERT|DIE SHOW) VON (.+?) (?:AM (\d{1,2})\.(\d{1,2})\.? |WIRD )/i.exec(
      value,
    );
    const nameOkay =
      !!named &&
      same(named[1]!).toUpperCase() === same(selected.title).toUpperCase() &&
      (!named[2] ||
        (Number(named[2]) === Number(date.slice(8)) &&
          Number(named[3]) === Number(date.slice(5, 7))));
    return (generic || nameOkay) && /\b(?:VERLEGT|HOCHVERLEGT)\b/i.test(value);
  };
  const candidates: OwnAnnouncement[] = [];
  for (const n of dedicated) {
    const value = clean(n),
      named = /^Leider muss die Show von (.+?) heute in Berlin\b/i.exec(value);
    if (
      value.length <= 1200 &&
      (own(value) ||
        (!!named &&
          same(named[1]!).toUpperCase() === same(selected.title).toUpperCase() &&
          /\bVERSCHOBEN\b/i.test(value)))
    )
      candidates.push({ text: value, kind: 'dedicated' });
  }
  if (new Set(candidates.map((c) => c.text)).size > 1) fail('conflicting-own-announcements');
  if (candidates.length) return candidates[0];
  for (const n of gig) {
    const children =
        'children' in n
          ? n.children.filter((c) => !(c.type === 'text' && /^\s*$/.test(c.data)))
          : [],
      first = children[0];
    let value = first && tag(first, 'p') ? clean(first) : '';
    if (first && !tag(first, 'p')) {
      const parts: string[] = [];
      let breaks = 0;
      for (const child of children) {
        if (['p', 'div', 'section', 'h1', 'h2', 'h3'].some((t) => tag(child, t))) break;
        if (tag(child, 'br')) {
          if (++breaks === 2) break;
          continue;
        }
        if (breaks) break;
        parts.push(clean(child));
      }
      value = parts.join(' ').replace(/\s+/g, ' ').trim();
    }
    if (value.length <= 1200 && own(value)) return { text: value, kind: 'leading' };
  }
  return undefined;
}
export interface Claim {
  observation: SourceOccurrence;
  navigation: string[];
  unresolvedLocation: boolean;
  missingDetailTitle: boolean;
}
/** Required detail corroboration only; optional prose/tickets/navigation are not a reason to fetch. */
function selectedDetail(
  doc: Node,
  url: string,
  card: Card,
  evidence: EvidenceRef,
  timestamp: string,
  allowTitleGap = false,
  allowDateDrop = false,
) {
  const header = one(
    doc,
    (n) => cls(n, 'event') && cls(n, 'event--header'),
    'missing-selected-event-header',
  );
  const selected = parseCard(header, evidence, timestamp, true);
  const missingDetailTitle = !selected.title;
  const title = card.title || selected.title;
  if (
    !compatible(
      { ...card, title: card.title || title },
      { ...selected, title: selected.title || title },
    ) ||
    selected.url !== url
  )
    fail('listing-detail-fields-mismatch');
  const scripts = nodes(
    doc,
    (n) => tag(n, 'script') && attr(n, 'type') === 'application/ld+json',
    true,
  );
  if (scripts.length !== 1) fail('missing-selected-structured-data');
  let ld: Record<string, unknown>;
  try {
    const raw =
      'children' in scripts[0]!
        ? scripts[0]!.children.map((c) => ('data' in c ? c.data : '')).join('')
        : '';
    ld = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return fail('invalid-selected-structured-json');
  }
  const comparedName = ld && typeof ld.name === 'string' ? structuredTitle(ld.name) : null;
  if (
    !ld ||
    Array.isArray(ld) ||
    comparedName === null ||
    ((!allowTitleGap || (title && comparedName)) &&
      same(ld.name as string) !== same(title) &&
      same(comparedName) !== same(title)) ||
    typeof ld.url !== 'string' ||
    detailURL(ld.url) !== url
  )
    fail('structured-identity-mismatch');
  selected.title = title || comparedName!;
  let date = card.date ?? selected.date;
  let structuredShow: string | null = null;
  let unusableDate = false;
  if (ld.startDate != null && ld.startDate !== '') {
    const m =
      typeof ld.startDate === 'string' &&
      /^(\d{4}-\d{2}-\d{2})T((?:[01]\d|2[0-3]):[0-5]\d):00\+00:00$/.exec(ld.startDate);
    if (!m) {
      if (
        !allowDateDrop ||
        selected.statusText ||
        /\b(?:HOCHVERLEGT|VERLEGT)\b/i.test(selected.subtitle)
      )
        fail(
          typeof ld.startDate === 'string'
            ? 'changed-structured-time-contract'
            : 'missing-structured-date-field',
        );
      unusableDate = true;
    } else {
      const selectedDate = LocalDateSchema.parse(m[1]);
      if (date !== null && date !== selectedDate) fail('listing-detail-date-mismatch');
      date = selectedDate;
      structuredShow = m[2]!;
    }
  }
  visibleDate(header, date);
  if (
    card.sortingConflict &&
    (nodes(header, (n) => cls(n, 'event__date--full')).length !== 1 ||
      selected.show !== '00:00' ||
      selected.doors !== null ||
      structuredShow !== '00:00')
  )
    fail('unproven-midnight-date-conflict');
  if (selected.show !== null && structuredShow !== null && structuredShow !== selected.show)
    fail('structured-labelled-show-mismatch');
  const place = ld.location as Record<string, unknown> | null;
  if (
    !place ||
    place['@type'] !== 'Place' ||
    place.name !== 'Astra Berlin' ||
    place.address !== 'Revaler Str. 99, 10245 Berlin'
  )
    fail('changed-structured-venue');
  return { header, selected, ld, date, structuredShow, missingDetailTitle, unusableDate };
}
export function readRequiredDetail(
  doc: Node,
  url: string,
  card: Card,
  evidence: EvidenceRef,
  timestamp: string,
  allowDateDrop = false,
) {
  const { selected, ld, date, structuredShow, unusableDate } = selectedDetail(
    doc,
    url,
    card,
    evidence,
    timestamp,
    true,
    allowDateDrop,
  );
  const announcement =
    date === null
      ? undefined
      : ownAnnouncement(
          nodes(doc, (n) => cls(n, 'detail__description')),
          nodes(doc, (n) => cls(n, 'gig__description')),
          selected,
          date,
        );
  return {
    card: {
      ...selected,
      date,
      labels: [...new Set([...card.labels, ...selected.labels])],
      evidence: [...card.evidence, evidence],
      rawDateText:
        selected.rawDateText ||
        (typeof ld.startDate === 'string' ? ld.startDate : (date ?? undefined)),
    },
    announcement,
    unusableDate,
    detailConfirmsStart: Boolean(
      selected.show && (selected.date !== null || structuredShow === selected.show),
    ),
  };
}
export function parseDetail(
  doc: Node,
  url: string,
  card: Card,
  source: SourceDefinition,
  evidence: EvidenceRef,
  timestamp: string,
): Claim {
  const { header, selected, ld, date, structuredShow, missingDetailTitle } = selectedDetail(
    doc,
    url,
    card,
    evidence,
    timestamp,
  );
  if (date === null) fail('missing-independent-full-date');
  const descriptionNodes = nodes(doc, (n) => cls(n, 'gig__description')),
    detailDescriptions = nodes(doc, (n) => cls(n, 'detail__description'));
  // Source-proven standalone alternative: one visible nonempty div directly inside div.detail.
  if (!descriptionNodes.length) {
    const standalone =
      detailDescriptions.length === 1 &&
      tag(detailDescriptions[0]!, 'div') &&
      !!detailDescriptions[0]!.parent &&
      tag(detailDescriptions[0]!.parent!, 'div') &&
      cls(detailDescriptions[0]!.parent!, 'detail') &&
      !!clean(detailDescriptions[0]!);
    if (!standalone && (detailDescriptions.length !== 0 || !emptyDetail(doc)))
      fail('missing-description-layout');
  }
  const descriptions = [
    ...new Set([...detailDescriptions, ...descriptionNodes].map(clean).filter(Boolean)),
  ];
  const tickets = [
    ...new Set(
      nodes(doc, (n) => cls(n, 'purchase-option'))
        .flatMap((n) => nodes(n, (v) => tag(v, 'a')))
        .map((n) => ticketURL(attr(n, 'href') ?? '')),
    ),
  ].sort();
  const refs = [...card.evidence, evidence];
  const notices: SourceOccurrence['facts']['notices'] = [];
  const add = (kind: SourceOccurrence['facts']['notices'][number]['kind'], value: string) =>
    notices.push({
      kind,
      text: value,
      priorSchedule: null,
      priorLocationIds: [],
      replacementOccurrenceId: null,
      evidence: [evidence],
    });
  if (structuredShow !== null && selected.show === null)
    add(
      'other',
      'Structured start is unlabelled in the selected header; preserved raw in evidence, not promoted to show time',
    );
  if (card.sortingConflict)
    add(
      'other',
      `Published midnight date conflict: visible selected date ${date} Start 00:00 agrees with selected structured date; listing data-realdate ${card.sortingConflict.sortingDate} 00:00 names the following calendar date. Literal published date/time retained unresolved; no midnight rollover inferred.`,
    );
  if (date!.startsWith('0021-'))
    add(
      'other',
      'Literal published year0021 retained unresolved; source weekday and modern biography do not justify a corrected year',
    );
  const rawDate =
    nodes(header, (n) => cls(n, 'event__date--full')).map(clean)[0] ||
    (typeof ld.startDate === 'string' && ld.startDate ? ld.startDate : date!);
  const rawShow = nodes(header, (n) => cls(n, 'event__time--start')).map(clean)[0] ?? rawDate;
  const rawDoors = nodes(header, (n) => cls(n, 'event__time--doors')).map(clean)[0];
  const showTime = civilTime(date!, selected.show, rawShow);
  const schedule = {
    show: card.sortingConflict
      ? EventTimeSchema.parse({
          ...showTime,
          resolution: 'unresolved',
          instant: null,
          offset: null,
          interpretation: `Published midnight date conflict: visible/structured ${date} 00:00 versus listing sorting ${card.sortingConflict.sortingDate} 00:00; literal source date/time retained without a guessed rollover instant`,
        })
      : showTime,
    doors: selected.doors ? civilTime(date!, selected.doors, rawDoors!) : null,
    end: null,
    rawDateText: rawDate,
  };
  const announcement = ownAnnouncement(detailDescriptions, descriptionNodes, selected, date!);
  const change = changes(selected, date!, schedule, evidence, announcement);
  notices.unshift(...change.notices);
  // A dedicated history lead is a literal historical notice, never a lifecycle/location override.
  for (const n of detailDescriptions) {
    const literal = clean(n);
    if (!/^NACHHOLTERMIN VOM\b/i.test(literal)) continue;
    const m = new RegExp(
      `^NACHHOLTERMIN VOM (${dateToken}|[A-Za-zä]+ \\d{4})(?: AUS DEM FESTSAAL KREUZBERG)?`,
      'i',
    ).exec(literal);
    if (
      !m ||
      literal.length > 1200 ||
      uncertainText(literal) ||
      !(dateParts(m[1]!) || dateParts('1. ' + m[1]!)) ||
      !annotations(literal.slice(m[0].length))
    )
      fail('unreviewed-dedicated-history');
    add('reschedule', literal);
  }
  const finalSchedule = change.oldSlot
    ? { show: civilTime(date!, null, rawDate), doors: null, end: null, rawDateText: rawDate }
    : schedule;
  const labels = [...new Set([...card.labels, ...selected.labels])]
    .sort()
    .map((value) => ({ field: 'category', value }));
  const facts: SourceOccurrence['facts'] = {
    kind: change.kind,
    title: selected.title,
    description: [selected.subtitle, ...descriptions].filter(Boolean).join(' / ') || null,
    schedule: finalSchedule,
    locationIds: change.locationIds,
    lifecycle: change.lifecycle,
    availability: change.availability,
    sourceLabels: labels,
    notices,
  };
  const key = url;
  const payloadHash = hash(
    JSON.stringify({
      facts: { ...facts, notices: notices.map(({ evidence, ...n }) => n) },
      tickets,
    }),
  );
  const observation = SourceOccurrenceSchema.parse({
    schemaVersion: 1,
    id: `observation:astra-${hash(source.id + key)}`,
    identity: {
      sourceId: source.id,
      occurrenceKey: key,
      keyStrength: 'occurrence_url',
      nativePerformanceId: null,
      productionId: null,
      aliases: [],
    },
    eventUrl: url,
    detailUrl: url,
    ticketUrls: tickets,
    facts,
    evidence: refs,
    payloadHash,
    firstSeenAt: timestamp,
    lastSeenAt: timestamp,
    lastConfirmedAt: null,
    lastConfirmedRunId: null,
  });
  const navigationNodes = nodes(doc, (n) => cls(n, 'show-navigation'));
  if (!navigationNodes.length) fail('missing-detail-navigation');
  const groups = navigationNodes.map((n) =>
    [
      ...new Set(
        nodes(n, (v) => tag(v, 'a'))
          .map((v) => attr(v, 'href') ?? '')
          .filter((h) => h.startsWith('/events/'))
          .map((h) => detailURL(h, url)),
      ),
    ].sort(),
  );
  if (new Set(groups.map((v) => JSON.stringify(v))).size !== 1)
    fail('conflicting-detail-navigation');
  return {
    observation,
    navigation: groups[0]!,
    unresolvedLocation: change.unresolved,
    missingDetailTitle,
  };
}
