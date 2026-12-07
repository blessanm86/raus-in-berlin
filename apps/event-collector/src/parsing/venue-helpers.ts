import type { resolveBerlinCivilTime } from '@raus-in-berlin/events';
import {
  attr,
  cleanText,
  cls,
  createHtmlReaders,
  decodeEntities,
  findNodes,
  parseHtml,
  parseHtmlBytes,
  rawNodeText,
  tag,
} from './html.js';
import { dateFromParts, germanMonths, germanShortMonths, germanMonthNumber } from './primitives.js';

/** The same deterministic parsing API is installed in the engine and its isolated replay. */
export const venueParsingHelpers = (resolveTime: typeof resolveBerlinCivilTime) =>
  Object.freeze({
    resolveBerlinCivilTime: (date: string, time: string | null) => resolveTime(date, time),
    dateFromParts,
    germanMonths,
    germanShortMonths,
    germanMonthNumber,
    attr,
    tag,
    cls,
    parseHtml,
    parseHtmlBytes,
    createHtmlReaders,
    findNodes,
    rawNodeText,
    decodeEntities,
    cleanText,
  });

export type VenueHelpers = ReturnType<typeof venueParsingHelpers> &
  Readonly<{ sha256: (text: string) => string }>;
