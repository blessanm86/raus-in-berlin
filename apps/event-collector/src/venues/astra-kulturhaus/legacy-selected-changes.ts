/** Frozen previously reviewed selected-header grammar; retain byte-identical prior observations. */
import {
  LocalDateSchema,
  type EvidenceRef,
  type EventSchedule,
  type SourceOccurrence,
} from '@raus-in-berlin/events';
import { germanMonths } from '../../parsing/primitives.js';
import { BUILDING, OFFSITE } from './definition.js';
import type { Card } from './normalize.js';
type Facts = SourceOccurrence['facts'];
const destinations =
  "ASTRA(?:\\s+KULTURHAUS)?|COLUMBIA\\s+THEATER|COLUMBIAHALLE|C-HALLE|LIDO|SO36|POSTBAHNHOF|K17|HUXLEY(?:S|'S)";
const numeric = '\\d{1,2}\\.\\d{1,2}\\.(?:\\d{4})?';
const dateToken = `(?:${numeric}|\\d{1,2}\\.\\s*(?:${germanMonths.join('|')})(?:\\s+\\d{4})?)`;
const to = '(?:INS?|IN DIE|IN DEN|IN DAS|ZUM|ZUR)';
const change = /\b(?:VERLEGT|RUNTERVERLEGT|VERSCHOBEN|MOVED|RELOCATED)\b/i;
const uncertain =
  /\b(?:NICHT|KEIN|KEINE|NOT|NEVER|FALLS|WENN|IF|WOULD|MAYBE|POSSIBLY)\b|WÜRDE|WÄRE/i;
const label = (s: string) => s.replace(/\s+/g, ' ').toUpperCase();
const months = germanMonths.map((month) => month.toLowerCase());
/** Compare only published components; never manufacture a missing year. */
function dateParts(literal: string) {
  const n = /^(\d{1,2})\.(\d{1,2})\.(\d{2}|\d{4})?$/.exec(literal),
    m = /^(\d{1,2})\.\s*([A-Za-zä]+)(?:\s+(\d{4}))?$/i.exec(literal);
  const day = n?.[1] ?? m?.[1],
    month = n ? Number(n[2]) : m ? months.indexOf(m[2]!.toLowerCase()) + 1 : 0,
    year = n?.[3] ?? m?.[3];
  return { day: Number(day), month, year };
}
function validDate(literal: string): boolean {
  const { day, month, year } = dateParts(literal);
  return LocalDateSchema.safeParse(
    `${year?.length === 4 ? year : '2000'}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
  ).success;
}
function sameDate(literal: string, date: string): boolean {
  const { day, month, year } = dateParts(literal);
  return (
    day === Number(date.slice(8)) &&
    month === Number(date.slice(5, 7)) &&
    (!year || year === date.slice(0, 4))
  );
}
const fullDate = '\\d{1,2}\\.\\d{1,2}\\.\\d{4}';
const mappingToken = `TICKETS VOM (${fullDate}) GELTEN FÜR DEN (${fullDate})(?![\\dA-Za-zä.])`;
function isoDate(literal: string): string {
  const { day, month, year } = dateParts(literal);
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}
function mappings(text: string): Array<{ from: string; to: string }> | null {
  const matches = [...text.matchAll(new RegExp(mappingToken, 'gi'))];
  if (matches.length > 4 || [...text.matchAll(/\bTICKETS VOM\b/gi)].length !== matches.length)
    return null;
  if (matches.some((m) => !validDate(m[1]!) || !validDate(m[2]!))) return null;
  const rows = matches.map((m) => ({ from: isoDate(m[1]!), to: isoDate(m[2]!) }));
  if (
    new Set(rows.map((r) => r.from)).size !== rows.length ||
    new Set(rows.map((r) => r.to)).size !== rows.length
  )
    return null;
  return rows;
}
function annotations(value: string): boolean {
  let rest = value;
  for (let i = 0; i < 8; i++) {
    rest = rest.replace(/^[.!?\s]+/, '');
    if (!rest) return true;
    const ticket =
      /^(?:(?:BEREITS GEKAUFTE |ALLE )?(?:KARTEN|TICKETS) BEHALTEN IHRE GÜLTIGKEIT(?:, KÖNNEN ABER AUCH DORT WO SIE GEKAUFT WURDEN ZURÜCK GEGEBEN WERDEN)?)/i.exec(
        rest,
      );
    const times =
      /^(?:EINLASS \d{1,2}:\d{2} \/\/ BEGINN \d{1,2}:\d{2} PÜNKTLICH|NEUE EINLASS\/BEGINNZEITEN)/i.exec(
        rest,
      );
    const mapping = new RegExp('^' + mappingToken, 'i').exec(rest);
    const match = ticket ?? times ?? mapping;
    if (match) {
      rest = rest.slice(match[0].length);
      continue;
    }
    // These source annotation heads name acts, never locations or schedule replacements.
    if (/^(?:SUPPORT:|SPECIAL GUESTS?:|AFTERSHOWPARTY:)/i.test(rest)) return true;
    return false;
  }
  return false;
}
/** Interpretation of the selected header only. Biography and linked extra shows are not inputs. */
export function legacyChanges(
  selected: Card,
  date: string,
  schedule: EventSchedule,
  evidence: EvidenceRef,
): {
  kind: Facts['kind'];
  lifecycle: Facts['lifecycle'];
  availability: Facts['availability'];
  locationIds: Facts['locationIds'];
  notices: Facts['notices'];
  unresolved: boolean;
  oldSlot: boolean;
} {
  const text = selected.subtitle,
    notices: Facts['notices'] = [];
  let locationIds: Facts['locationIds'] = [BUILDING],
    unresolved = false,
    oldSlot = false;
  let lifecycle: Facts['lifecycle'] = selected.status === 'cancelled' ? 'cancelled' : 'unknown',
    availability: Facts['availability'] = selected.status === 'sold_out' ? 'sold_out' : 'unknown';
  const add = (
    kind: Facts['notices'][number]['kind'],
    value: string,
    priorLocationIds: Facts['locationIds'] = [],
    priorSchedule: EventSchedule | null = null,
  ) =>
    notices.push({
      kind,
      text: value,
      priorSchedule,
      priorLocationIds,
      replacementOccurrenceId: null,
      evidence: [evidence],
    });
  if (selected.status === 'cancelled') add('cancellation', selected.statusText!);
  const routePatterns = [
    new RegExp(
      `\\b(?:RUNTER)?VERLEGT(?:\\s+AUF DEN\\s+${numeric})?\\s+${to}\\s+(${destinations})\\b`,
      'gi',
    ),
    new RegExp(`\\b${to}\\s+(${destinations})\\s+(?:RUNTER)?VERLEGT\\b`, 'gi'),
  ];
  const routes = routePatterns
    .flatMap((p) =>
      [...text.matchAll(p)].map((m) => ({
        value: label(m[1]!) === "HUXLEY'S" ? 'HUXLEYS' : label(m[1]!),
        index: m.index,
        end: m.index + m[0].length,
      })),
    )
    .sort((a, b) => a.index - b.index);
  const targets = [...new Set(routes.map((r) => r.value))];
  const dateTargets = [
    ...text.matchAll(new RegExp(`\\bAUF DEN\\s+(${dateToken})(?![\\dA-Za-zä.])`, 'gi')),
  ];
  if (change.test(text) || selected.status === 'relocation' || /\bTICKETS VOM\b/i.test(text)) {
    // After a route only observed annotation families are allowed; never infer a second destination from them.
    const tail = routes.length
      ? text.slice(routes[routes.length - 1]!.end).replace(/^[.!?\s]+/, '')
      : '';
    const annotation = annotations(tail);
    const remaining = routes.reduceRight((s, r) => s.slice(0, r.index) + s.slice(r.end), text);
    const changeCount = [
      ...text.matchAll(/\b(?:VERLEGT|RUNTERVERLEGT|VERSCHOBEN|MOVED|RELOCATED)\b/gi),
    ].length;
    const targetTail =
      dateTargets.length === 1
        ? text
            .slice(dateTargets[0]!.index! + dateTargets[0]![0].length)
            .replace(/^\s*(?:VERLEGT|VERSCHOBEN)\b/i, '')
        : '';
    const ticketDates = mappings(text);
    const dateOnly =
      routes.length === 0 &&
      dateTargets.length === 1 &&
      changeCount === 1 &&
      annotations(targetTail);
    const extraChange = change.test(remaining) && !dateOnly;
    const labelled = [...text.matchAll(/\b(EINLASS|BEGINN)\s+(\d{1,2}:\d{2})/gi)];
    const timeConflict = labelled.some(
      (m) => m[2] !== (m[1]!.toUpperCase() === 'EINLASS' ? selected.doors : selected.show),
    );
    if (
      uncertain.test(text) ||
      targets.length > 1 ||
      extraChange ||
      !annotation ||
      timeConflict ||
      (!routes.length && !dateOnly) ||
      dateTargets.length > 1 ||
      dateTargets.some((m) => !validDate(m[1]!)) ||
      ticketDates === null ||
      (!!ticketDates.length && dateTargets.length !== 1)
    ) {
      unresolved = true;
      locationIds = [];
      add('relocation', text || selected.statusText!, [BUILDING]);
    } else {
      if (routes.length) {
        const target = targets[0]!;
        const incoming = target === 'ASTRA' || target === 'ASTRA KULTURHAUS';
        locationIds = incoming ? [BUILDING] : [OFFSITE[target]!];
        // Preserve the already accepted modern notice verbatim, including its source ticket suffix.
        const legacy =
            /RUNTERVERLEGT INS COLUMBIA THEATER\. BEREITS GEKAUFTE TICKETS BEHALTEN IHRE GÜLTIGKEIT!/i.exec(
              text,
            ),
          lido = /DIE SHOW WIRD INS LIDO VERLEGT!(?: KARTEN BEHALTEN IHRE GÜLTIGKEIT!)?/i.exec(
            text,
          );
        add('relocation', legacy?.[0] ?? lido?.[0] ?? text, incoming ? [] : [BUILDING]);
      }
      if (dateTargets.length) {
        const target = dateTargets[0]![1]!;
        oldSlot = !sameDate(target, date);
        const own = ticketDates!.filter((m) => (oldSlot ? m.from === date : m.to === date));
        if (ticketDates!.length && (own.length !== 1 || !sameDate(target, own[0]!.to))) {
          unresolved = true;
          oldSlot = false;
          locationIds = [];
          add('other', text);
        } else {
          lifecycle = oldSlot ? 'rescheduled' : lifecycle;
          add('reschedule', text, [], oldSlot ? schedule : null);
        }
      }
    }
  }
  // Explicit current replacement history: keep the independently selected current schedule.
  if (/\bNACHHOLTERMIN\b/i.test(text)) {
    const historyDate = `(?:\\d{1,2}\\.\\d{1,2}\\.(?:\\d{2}|\\d{4})?|${dateToken})`;
    const history = new RegExp(
      `\\bNACHHOLTERMIN (?:FÜR DAS KONZERT )?VOM\\s+(${historyDate})(?![\\dA-Za-zä.])`,
      'i',
    ).exec(text);
    if (
      !history ||
      !validDate(history[1]!) ||
      uncertain.test(text) ||
      !annotations(
        text
          .slice(history.index + history[0].length)
          .replace(/^\s+IM POSTBAHNHOF(?=[.!?\s]|$)/i, ''),
      )
    ) {
      unresolved = true;
      add('other', text);
    } else add('reschedule', text);
  }
  const cancellation = /\b(?:ABGESAGT|CANCELLED|CANCELED)\b/i.test(text),
    sold = /\b(?:AUSVERKAUFT|SOLD\s*OUT)\b/i.test(text);
  if (cancellation || sold) {
    const foreign = /\b(?:DAS\s+)?KONZERT\s+(?:DER|VON)\s+(.+?)\s+AM\s+\d/i.exec(text),
      different =
        !!foreign &&
        (!label(selected.title).includes(label(foreign[1]!)) ||
          /\b(?:AFTERSHOW|PARTY)\b/i.test(selected.title));
    const mixed =
      /\bKONZERT\s+AUSVERKAUFT\b/i.test(text) &&
      /\b(?:NOCH\s+)?TICKETS\s+FÜR\s+DIE\s+PARTY\b/i.test(text);
    const statusContext = text.split(/\b(?:SUPPORT:|SPECIAL GUESTS?:|LIVE:|DJ LINEUP:)/i)[0]!;
    const negated =
      /\b(?:NICHT|NOT|NEVER|FALLS|WENN|IF|WOULD|MAYBE)\b/i.test(statusContext) ||
      /\b(?:NICHT|NOT|NEVER|FALLS|WENN|IF|WOULD|MAYBE)\s+(?:ABGESAGT|CANCELLED|CANCELED|AUSVERKAUFT|SOLD\s*OUT)\b/i.test(
        text,
      );
    if (different || mixed) {
      add('other', text);
    } else if (negated) {
      unresolved = true;
      add('other', text);
    } else {
      if (cancellation) {
        lifecycle = 'cancelled';
        if (selected.status !== 'cancelled') add('cancellation', text);
      }
      if (sold) availability = 'sold_out';
    }
  }
  return {
    kind: oldSlot ? 'notice' : 'performance',
    lifecycle,
    availability,
    locationIds,
    notices,
    unresolved,
    oldSlot,
  };
}
