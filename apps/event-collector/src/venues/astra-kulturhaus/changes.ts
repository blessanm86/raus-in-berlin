import type { EvidenceRef, EventSchedule, SourceOccurrence } from '@raus-in-berlin/events';
import { BUILDING } from './definition.js';
import type { Card } from './normalize.js';
import { legacyChanges } from './legacy-selected-changes.js';
import { dateChange } from './change-dates.js';
import { locationChange } from './change-locations.js';
import { annotations, billingText, uncertainText } from './change-text.js';
type Facts = SourceOccurrence['facts'];
export interface ChangeResult {
  kind: Facts['kind'];
  lifecycle: Facts['lifecycle'];
  availability: Facts['availability'];
  locationIds: Facts['locationIds'];
  notices: Facts['notices'];
  unresolved: boolean;
  oldSlot: boolean;
}
export interface OwnAnnouncement {
  text: string;
  kind: 'dedicated' | 'leading';
}
/** Bounded selected-title markers; ordinary artist names are never a global prose corpus. */
function titleNotice(title: string): string {
  const decorated = /\+{3}\s*((?:HOCH|RUNTER)?VERLEGT\b[^]*?)\+{3}/i.exec(title);
  const sold = /\b(?:AUSVERKAUFT|SOLD\s*OUT)\b/i.exec(title);
  return decorated?.[1] ?? (sold ? title : '');
}
/** Read selected source notices, with a separately gated own-event announcement fallback. */
export function changes(
  selected: Card,
  date: string,
  schedule: EventSchedule,
  evidence: EvidenceRef,
  announcement?: OwnAnnouncement,
): ChangeResult {
  const legacy = legacyChanges(selected, date, schedule, evidence),
    marker = titleNotice(selected.title);
  const text = [selected.subtitle, marker].filter(Boolean).join(' / '),
    plain = billingText(text);
  const extended =
    /\b(?:HOCHVERLEGT(?:ER)?|RESTKARTEN|ERHÄLTLICH)\b/i.test(text) ||
    selected.status === 'date_change' ||
    !!marker ||
    !!announcement;
  // Earlier validated source rows keep their exact notice payload. Unresolved rows are interpreted only by the bounded extension below.
  if (!legacy.unresolved && !extended && !dateChange(text, date, false).invalid) return legacy;
  const notices: Facts['notices'] = [];
  let lifecycle: Facts['lifecycle'] = selected.status === 'cancelled' ? 'cancelled' : 'unknown',
    availability: Facts['availability'] = selected.status === 'sold_out' ? 'sold_out' : 'unknown',
    oldSlot = false,
    unresolved = false,
    locationIds: Facts['locationIds'] = [BUILDING];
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
  const fail = () => {
    unresolved = true;
    locationIds = [];
  };
  if (selected.status === 'cancelled') add('cancellation', selected.statusText!);
  const cancellation = /\b(?:ABGESAGT|CANCELLED|CANCELED)\b/i.test(plain),
    sold = /\b(?:AUSVERKAUFT|SOLD\s*OUT)\b/i.test(plain);
  const foreign = /\b(?:DAS\s+)?KONZERT\s+(?:DER|VON)\s+(.+?)\s+AM\s+\d/i.exec(plain),
    different =
      !!foreign &&
      (!selected.title.toUpperCase().includes(foreign[1]!.toUpperCase()) ||
        /\b(?:AFTERSHOW|PARTY)\b/i.test(selected.title));
  const mixedParty =
    /\bKONZERT\s+AUSVERKAUFT\b/i.test(plain) &&
    /\b(?:NOCH\s+)?TICKETS\s+FÜR\s+DIE\s+PARTY\b/i.test(plain);
  const mixedChannels =
    /\b(?:RESTKARTEN|TICKETS)\b[^]*?\bABENDKASSE\b/i.test(plain) &&
    /\b(?:NOCH|WENIGE)\b/i.test(plain) &&
    sold;
  if (different || mixedParty || mixedChannels) {
    availability = mixedChannels ? 'unknown' : availability;
    add('other', text);
  } else if (cancellation || sold) {
    if (uncertainText(text)) {
      fail();
      add('other', text);
    } else {
      if (cancellation) {
        lifecycle = 'cancelled';
        if (selected.status !== 'cancelled') add('cancellation', text);
      }
      if (sold) availability = 'sold_out';
    }
  }
  const available =
    /\bRESTKARTEN AUF\s+\S+|\bTICKETS FÜR DAS KONZERT SIND WEITERHIN ERHÄLTLICH\b/i.test(plain);
  if (available && !sold && !different && !mixedParty && !uncertainText(text))
    availability = 'available';
  // Only primary selected text supplies status. The body fallback supplies a bounded move/date claim, never availability.
  const ownChange =
    /\b(?:(?:HOCH|RUNTER)?VERLEGT(?:ER)?|VERSCHOBEN|MOVED|RELOCATED|NACHHOLTERMIN|TICKETS VOM)\b/i.test(
      plain,
    ) ||
    selected.status === 'relocation' ||
    selected.status === 'date_change' ||
    /\bFINDET\b[^]*?\bSTATT\b/i.test(plain);
  if (ownChange) {
    const changeText = [
      selected.subtitle,
      /\b(?:VERLEGT|HOCHVERLEGT|RUNTERVERLEGT)\b/i.test(marker) ? marker : '',
    ]
      .filter(Boolean)
      .join(' / ');
    const semanticText = announcement ? changeText + ' ' + announcement.text : changeText;
    const dateInfo = dateChange(semanticText, date, selected.status === 'date_change'),
      route = locationChange(semanticText, selected.status === 'relocation');
    const labelled = [...semanticText.matchAll(/\b(EINLASS|BEGINN)\s+(\d{1,2}:\d{2})/gi)],
      timeConflict = labelled.some(
        (m) => m[2] !== (m[1]!.toUpperCase() === 'EINLASS' ? selected.doors : selected.show),
      );
    // Additional show/party clauses stay literal, never a second route. Route extraction stops at that scoped annotation.
    const tailStart = Math.max(dateInfo.end, route.end),
      tail = tailStart ? semanticText.slice(tailStart) : '';
    const knownOpaque =
      selected.status === 'relocation' &&
      !/\b(?:VERLEGT|VERSCHOBEN|HOCHVERLEGT)\b/i.test(plain) &&
      !announcement;
    const history =
      /\b(?:NACHHOLTERMIN|TICKETS VOM|VERLEGT VOM)\b/i.test(semanticText) &&
      dateInfo.role === 'current';
    const pendingOnly = dateInfo.role === 'postponed' && dateInfo.end === 0;
    const datedHistoryOnly =
      dateInfo.role === 'current' &&
      /\bVERLEGT VOM\s+\d/i.test(semanticText) &&
      !route.end &&
      !/\b(?:INS?|IN'S|IN DIE|IN DEN|IN DAS|IM)\s+\S+/i.test(semanticText);
    const unknownRouteDateOnly =
      dateInfo.role !== 'none' &&
      !/\b(?:INS?|IN'S|IN DIE|IN DEN|IN DAS|IM)\s+\S+/i.test(semanticText);
    const tailOkay =
      annotations(tail) ||
      knownOpaque ||
      pendingOnly ||
      !!announcement ||
      (history && /\bHOCHVERLEGTER ZUSATZTERMIN AUS DEM BI NUU\b/i.test(semanticText));
    if (
      uncertainText(semanticText, true) ||
      (/\bAUF DEN\b/i.test(semanticText) &&
        !/\b(?:(?:HOCH|RUNTER)?VERLEGT|VERSCHOBEN)\b/i.test(semanticText)) ||
      dateInfo.invalid ||
      (route.invalid && !unknownRouteDateOnly && !datedHistoryOnly) ||
      timeConflict ||
      !tailOkay ||
      (dateInfo.role === 'none' && !route.present)
    ) {
      fail();
      add('relocation', text || selected.statusText!);
    } else {
      if (
        route.present &&
        !datedHistoryOnly &&
        !(
          route.unknown &&
          dateInfo.role !== 'none' &&
          !/\b(?:VOM|AUS DEM|AUS DER)\b/i.test(semanticText)
        )
      ) {
        locationIds = route.ids;
        const prior = route.incoming || route.unknown ? [] : [BUILDING];
        // A generic relocation badge explained entirely by a dated postponement is not a venue change.
        if (!(
          route.unknown &&
          dateInfo.role !== 'none' &&
          !/\b(?:HOCH|RUNTER)?VERLEGT(?:ER)?\b/i.test(semanticText)
        )) {
          const literal = announcement ? selected.subtitle + ' / ' + announcement.text : text;
          add('relocation', literal || selected.statusText!, prior);
        } else locationIds = [BUILDING];
      }
      if (dateInfo.role !== 'none') {
        oldSlot = dateInfo.role === 'old' || dateInfo.role === 'postponed';
        if (oldSlot) lifecycle = dateInfo.role === 'old' ? 'rescheduled' : 'postponed';
        add(
          'reschedule',
          announcement
            ? selected.subtitle + ' / ' + announcement.text
            : text || selected.statusText!,
          [],
          oldSlot ? schedule : null,
        );
      }
      // Explicit selected cancellation plus the selected postponed badge/unknown makeup is an unresolved source conflict, not parser uncertainty.
      if (cancellation && selected.status === 'date_change') {
        oldSlot = true;
        lifecycle = 'unknown';
        if (!notices.some((n) => n.kind === 'reschedule')) add('reschedule', text, [], schedule);
        add(
          'other',
          'Published selected cancellation and postponement claims conflict; no lifecycle winner or replacement date inferred',
        );
      }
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
