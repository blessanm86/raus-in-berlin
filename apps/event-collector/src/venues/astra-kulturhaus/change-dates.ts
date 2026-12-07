import { LocalDateSchema } from '@raus-in-berlin/events';
import { dateFromParts, germanMonths } from '../../parsing/primitives.js';
const monthNames = germanMonths.map((month) => month.toLowerCase());
export const dateToken = `(?:\\d{1,2}\\.\\d{1,2}(?:\\.(?:\\d{4}|\\d{2}))?\\.?|\\d{1,2}\\.\\s*(?:${monthNames.join('|')})(?:\\s+\\d{4})?)`;
const boundary = '(?![\\dA-Za-zä.])';
export interface DateParts {
  day: number;
  month: number;
  year: string | undefined;
}
/** Calendar validation only. A surrogate is never returned as an asserted source year. */
export function dateParts(literal: string): DateParts | null {
  const n = /^(\d{1,2})\.(\d{1,2})(?:\.(\d{4}|\d{2}))?\.?$/.exec(literal.trim()),
    m = /^(\d{1,2})\.\s*([a-zä]+)(?:\s+(\d{4}))?$/i.exec(literal.trim());
  if (!n && !m) return null;
  const day = Number(n?.[1] ?? m?.[1]),
    month = n ? Number(n[2]) : monthNames.indexOf(m![2]!.toLowerCase()) + 1,
    year = n?.[3] ?? m?.[3],
    validationYear = year?.length === 4 ? year : year ? String(2000 + Number(year)) : '2000';
  if (!LocalDateSchema.safeParse(dateFromParts(String(day), String(month), validationYear)).success)
    return null;
  return { day, month, year };
}
export function sameDate(literal: string, date: string): boolean {
  const p = dateParts(literal);
  return (
    !!p &&
    p.day === Number(date.slice(8)) &&
    p.month === Number(date.slice(5, 7)) &&
    (!p.year || (p.year.length === 2 ? p.year === date.slice(2, 4) : p.year === date.slice(0, 4)))
  );
}
const full = '\\d{1,2}\\.\\d{1,2}\\.\\d{4}';
export const mappingToken = `TICKETS VOM (${full}) GELTEN FÜR DEN (${full})${boundary}`;
export interface DateChange {
  role: 'none' | 'old' | 'current' | 'postponed';
  invalid: boolean;
  end: number;
  target: string | null;
}
/** Interpret supplied date components, never construct a replacement occurrence or clock. */
export function dateChange(text: string, date: string, badge: boolean): DateChange {
  let end = 0;
  const result = (
    role: DateChange['role'],
    target: string | null = null,
    invalid = false,
  ): DateChange => ({ role, target, invalid, end });
  const mappingMatches = [...text.matchAll(new RegExp(mappingToken, 'gi'))];
  const retentionMatches = [
    ...text.matchAll(
      new RegExp(`\\bTICKETS VOM\\s+(${dateToken})${boundary}\\s+BEHALTEN\\b`, 'gi'),
    ),
  ];
  if (
    retentionMatches.some((m) => !dateParts(m[1]!)) ||
    mappingMatches.length > 4 ||
    [...text.matchAll(/\bTICKETS VOM\b/gi)].length !==
      mappingMatches.length + retentionMatches.length ||
    (mappingMatches.length > 0 && retentionMatches.length > 0)
  )
    return result('none', null, true);
  const mappings = mappingMatches.map((m) => ({ from: m[1]!, to: m[2]! }));
  if (
    mappings.some((m) => !dateParts(m.from) || !dateParts(m.to)) ||
    new Set(mappings.map((m) => JSON.stringify(dateParts(m.from)))).size !== mappings.length ||
    new Set(mappings.map((m) => JSON.stringify(dateParts(m.to)))).size !== mappings.length
  )
    return result('none', null, true);
  // A shared month range/multiple-day target is literal context, not a slot mapping.
  const range =
    /\bAUF DEN\s+(\d{1,2})\.\s*(?:-|–|UND)\s*(\d{1,2}\.\d{1,2}(?:\.(?:\d{4}|\d{2}))?\.?)(?![\dA-Za-zä.])/i.exec(
      text,
    );
  if (range) {
    end = range.index + range[0].length;
    const p = dateParts(range[2]!);
    if (
      !p ||
      !dateParts(`${range[1]}.${p.month}${p.year ? '.' + p.year : '.'}`) ||
      Number(range[1]) > p.day
    )
      return result('none', range[0], true);
    // An interval containing the selected date cannot tell us which replacement slot it denotes.
    const selectedDay = Number(date.slice(8));
    if (
      p.month === Number(date.slice(5, 7)) &&
      (!p.year || p.year === (p.year.length === 2 ? date.slice(2, 4) : date.slice(0, 4))) &&
      selectedDay >= Number(range[1]) &&
      selectedDay <= p.day
    )
      return result('none', range[0], true);
    return result('old', range[0]);
  }
  const direct = [
    ...text.matchAll(new RegExp(`\\bAUF(?: DEN)?\\s+(${dateToken})${boundary}`, 'gi')),
  ];
  // Explicit destination followed by AM is selected TO date, not FROM's old date.
  if (!direct.length) {
    const am = new RegExp(
      `\\b(?:INS?|IN'S|IN DIE|IN DEN|IN DAS|IM)\\s+[^.!?]{1,60}?\\s+AM\\s+(${dateToken})${boundary}`,
      'gi',
    );
    for (const m of text.matchAll(am)) direct.push(m);
  }
  if (!direct.length && /\bVERSCHOBEN\s*\/\s*VERLEGT\s*:/i.test(text)) {
    const m = new RegExp(`\\bVERLEGT\\s*:\\s*(${dateToken})${boundary}`, 'i').exec(text);
    if (m) direct.push(m);
  }
  if (!direct.length && /\bNACHHOLEN\b/i.test(text)) {
    const m = new RegExp(
      `\\bAM\\s+(?:(?:Montag|Dienstag|Mittwoch|Donnerstag|Freitag|Samstag|Sonntag),?\\s+)?(${dateToken})${boundary}`,
      'i',
    ).exec(text);
    if (m) direct.push(m);
  }
  const unique = [...new Set(direct.map((m) => m[1]!.toLowerCase()))];
  if (unique.length > 1) return result('none', null, true);
  if (direct.length) {
    const m = direct[direct.length - 1]!,
      target = m[1]!;
    end = m.index! + m[0].length;
    if (!dateParts(target)) return result('none', target, true);
    const current = sameDate(target, date),
      own = mappings.filter((r) => sameDate(current ? r.to : r.from, date));
    if (
      mappings.length &&
      (own.length !== 1 ||
        !sameDate(
          target,
          `${own[0]!.to.split('.')[2]}-${own[0]!.to.split('.')[1]!.padStart(2, '0')}-${own[0]!.to.split('.')[0]!.padStart(2, '0')}`,
        ))
    )
      return result('none', target, true);
    return result(current ? 'current' : 'old', target);
  }
  // A lexical AUF DEN with a malformed date must never degrade to an unknown-day notice.
  if (/\bAUF DEN\b/i.test(text)) return result('none', null, true);
  if (mappings.length) {
    end = Math.max(...mappingMatches.map((m) => m.index! + m[0].length));
    return result(
      mappings.filter((m) => sameDate(m.to, date)).length === 1 &&
        !mappings.some((m) => sameDate(m.from, date))
        ? 'current'
        : 'none',
      null,
      !(
        mappings.filter((m) => sameDate(m.to, date)).length === 1 &&
        !mappings.some((m) => sameDate(m.from, date))
      ),
    );
  }
  const history = new RegExp(
    `\\b(?:NACHHOLTERMIN(?: FÜR DAS KONZERT)? VOM|VERLEGT VOM|TICKETS VOM)\\s+(${dateToken})${boundary}`,
    'i',
  ).exec(text);
  if (history) {
    end = history.index + history[0].length;
    return result('current', history[1]!, !dateParts(history[1]!));
  }
  const parenthetic = new RegExp(`\\bNACHHOLTERMIN\\s*\\((${dateToken})\\)`, 'i').exec(text);
  if (parenthetic) {
    end = parenthetic.index + parenthetic[0].length;
    return result('current', parenthetic[1]!, !dateParts(parenthetic[1]!));
  }
  if (
    /\bNACHHOLTERMIN\b/i.test(text) &&
    !/\b(?:FÜR DEN NACHHOLTERMIN|DATUM NOCH UNKLAR)\b/i.test(text)
  ) {
    const m = /\bNACHHOLTERMIN(?=[.!\s]|$)/i.exec(text);
    if (m) {
      end = m.index + m[0].length;
      return result('current');
    }
    return result('none', null, true);
  }
  const period = /\bTOUR AUF\s+([A-ZÄ]+)\s+(\d{4})\s+VERSCHOBEN\b/i.exec(text);
  if (period) {
    end = period.index + period[0].length;
    const month = monthNames.indexOf(period[1]!.toLowerCase()) + 1;
    if (!month) return result('none', period[0], true);
    return result(
      month === Number(date.slice(5, 7)) && period[2] === date.slice(0, 4)
        ? 'current'
        : 'postponed',
      period[0],
    );
  }
  if (/\bAUF(?!\s+GRUND\b)\s+/i.test(text) && !/\bAUF \d{4}(?!\d)(?:[.!\s]|$)/i.test(text))
    return result('none', null, true);
  if (/\bVERSCHOBEN\b/i.test(text) || badge) {
    const m =
      /\bVERSCHOBEN(?:\s*\((?:(?:TERMIN|DATUM)(?: NOCH)? (?:UNKLAR|FOLGT)|FRÜHLING \d{4})\)|\s+AUF \d{4}(?:\s*\(DATUM UNKLAR\))?)?/i.exec(
        text,
      );
    end = m ? m.index + m[0].length : 0;
    return result('postponed', m?.[0] ?? null);
  }
  return result('none');
}
