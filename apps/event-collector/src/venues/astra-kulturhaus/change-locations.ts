import { BUILDING, OFFSITE } from './definition.js';
import { dateToken } from './change-dates.js';
const labels: ReadonlyArray<readonly [string, string]> = [
  ['ASTRA(?:\\s+KULTURHAUS)?', 'ASTRA'],
  ['COLUMBIA[ -]?THEATER(?: BERLIN)?', 'COLUMBIA THEATER'],
  ['COLUMBIA\\s*HALLE', 'COLUMBIAHALLE'],
  ['COLOMBIAHALLE', 'COLOMBIAHALLE'],
  ['CASSOIOPEIA', 'CASSOIOPEIA'],
  ['C-HALLE', 'C-HALLE'],
  ["HUXLEY(?:S|'S)", 'HUXLEYS'],
  ['C-CLUB\\s*\\+\\s*CRYSTAL', 'C-CLUB + CRYSTAL'],
  ['C-CLUB', 'C-CLUB'],
  ['BI\\s*NUU', 'BI NUU'],
  ...[
    'LIDO',
    'SO36',
    'POSTBAHNHOF',
    'K17',
    'TEMPODROM',
    'FRANNZ CLUB',
    'SCHWUZ',
    'GRETCHEN',
    'BADEHAUS',
    'HEIMATHAFEN NEUKÖLLN',
    'KESSELHAUS',
    'FESTSAAL KREUZBERG',
    'METROPOL',
    'HOLE44',
    'UBER EATS MUSIC HALL',
  ].map((s) => [s, s] as const),
];
const names = labels.map(([s]) => s).join('|'),
  preposition = "(?:INS?|IN'S|IN DIE|IN DEN|IN DAS|ZUM|ZUR|IM)";
export interface LocationChange {
  present: boolean;
  unknown: boolean;
  invalid: boolean;
  ids: Array<typeof BUILDING>;
  incoming: boolean;
  end: number;
}
/** Only positive TO/AT clauses in the current own notice. FROM never implies Astra. */
export function locationChange(text: string, relocationBadge: boolean): LocationChange {
  const dateMove = /\bVERSCHOBEN\b/i.test(text);
  const moving = /\b(?:(?:HOCH|RUNTER)?VERLEGT(?:ER)?|MOVED|RELOCATED)\b/i.test(text),
    at = /\bFINDET\b[^]*?\bSTATT\b/i.test(text);
  let matches =
    moving || at || dateMove
      ? [...text.matchAll(new RegExp(`\\b${preposition}\\s+(${names})(?=$|[.!?,;:+ \\t])`, 'gi'))]
      : [];
  const extra = /\b(?:ZUSATZSHOW|OFFICIAL AFTERSHOW PARTY)\b/i.exec(text)?.index;
  if (extra !== undefined) matches = matches.filter((m) => m.index! < extra);
  const targetStart = /\bAUF(?: DEN)?\b/i.exec(text)?.index;
  if (targetStart !== undefined)
    matches = matches.filter((m) => !/^IM\s/i.test(m[0]) || m.index! > targetStart);
  // Only AT...STATT or explicit move/date destination context; other embedded venue mentions are not routes.
  const canonical = (s: string) =>
    labels.find(([pattern]) => new RegExp('^(?:' + pattern + ')$', 'i').test(s))?.[1];
  if (!matches.length && /\bVERSCHOBEN\s*\/\s*VERLEGT\s*:/i.test(text)) {
    const m = new RegExp(
      `\\bVERLEGT\\s*:\\s*${dateToken}\\s+(${names})(?=$|[.!?,;:+ \\t])`,
      'i',
    ).exec(text);
    if (m) matches.push(m);
  }
  const toClauses = [...text.matchAll(/\b(?:INS|IN'S|IN DIE|IN DEN|IN DAS|ZUM|ZUR)\s+/gi)];
  const explicitUnknown = toClauses.some((m) => !matches.some((r) => r.index === m.index));
  const targets = [...new Set(matches.map((m) => canonical(m[1]!)))],
    present = moving || at || relocationBadge || (dateMove && matches.length > 0);
  const invalid = targets.length > 1 || matches.some((m) => !canonical(m[1]!));
  const target = targets[0],
    incoming = target === 'ASTRA';
  const ids = target ? [incoming ? BUILDING : OFFSITE[target]!] : [];
  // Known FROM-only or opaque badge is published uncertainty, not a guessed destination.
  const origins =
    'PBHF ?CLUB|PHBFCLUB|COLUMBIA ?THEATER|BI ?NUU|POSTBAHNHOF|RITTER BUTZKE|COLUMBIAHALLE|HEIMATHAFEN NEUKÖLLN|FESTSAAL KREUZBERG|SO36|LIDO';
  const origin = new RegExp(
    `\\b(?:(?:HOCH|RUNTER)?VERLEGT\\s+(?:VOM|AUS DEM|AUS DER)|HOCHVERLEGTER ZUSATZTERMIN AUS DEM)\\s+(${origins})(?=$|[.!?,;:+ \\t])(?:\\s*\\(${dateToken}\\))?`,
    'i',
  ).exec(text);
  const originOnly = !!origin;
  const unexplainedTo =
    !targets.length &&
    /\b(?:INS?|IN'S|IN DIE|IN DEN|IN DAS|ZUM|ZUR|IM)\s+/i.test(text) &&
    moving &&
    !originOnly;
  return {
    present,
    unknown: present && !target,
    invalid:
      invalid ||
      explicitUnknown ||
      unexplainedTo ||
      (!target && present && !originOnly && !relocationBadge),
    ids,
    incoming,
    end: matches.length
      ? Math.max(...matches.map((m) => m.index! + m[0].length))
      : origin
        ? origin.index + origin[0].length
        : 0,
  };
}
