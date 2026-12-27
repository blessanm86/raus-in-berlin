const endpoint = 'https://brotfabrik-berlin.de/wp-json/tribe/events/v1/events/';
const pageSize = 50;
/** @type {Record<number, string>} */
const rooms = {
  58: 'location:brotfabrik-atelier',
  204: 'location:brotfabrik-kino',
  549: 'location:brotfabrik-buehne',
  1641: 'location:brotfabrik-galerie',
};

/** @typedef {{id?: number, title?: string, url?: string, venue?: {id?: number} | [], start_date?: string, end_date?: string, all_day?: boolean, timezone?: string}} Event */
/** @typedef {{rest_url?: string, next_rest_url?: string | null, total: number, total_pages: number, events: Event[]}} Programme */
/** @typedef {{page: number, total: number, seen: number[], url: string, hadRows: boolean}} Cursor */

/** @param {string | undefined} stamp @param {boolean} allDay */
function clock(stamp, allDay) {
  const [, date = '', time] = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/.exec(stamp ?? '') ?? [];
  const parsed = new Date(date);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date)
    return { date: '', time: null };
  return { date, time: allDay ? null : (time ?? null) };
}

/** @param {TransitionInput} input @param {TransitionHelpers} helpers @returns {TransitionResult} */
export function transition(input, helpers) {
  const {
    response,
    context: { kind, source, scope, referenceTime },
  } = input;
  const cursor = /** @type {Cursor | null} */ (input.state);
  if (
    kind !== 'page' ||
    !/^application\/json\b/i.test(response.contentType ?? '') ||
    response.url !== (cursor?.url ?? source.entryUrls[0]) ||
    /rel\s*=\s*"?next\b/i.test(response.safePaginationHeaders?.link ?? '')
  )
    throw Error('brotfabrik-programme-representation');
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(
    Date.parse(referenceTime),
  );
  if (scope.kind !== 'date-bounded' || !scope.from || scope.from < today)
    throw Error('brotfabrik-upcoming-scope-required');

  const page = cursor?.page ?? 1;
  const programme = /** @type {Programme} */ (JSON.parse(response.body));
  const { total, total_pages: pages, events, rest_url: echo, next_rest_url: next } = programme;
  const remaining = total - (page - 1) * pageSize;
  // The first request lets the official site choose today's start. Every continuation
  // must preserve that same Berlin date, including if the crawl crosses midnight.
  if (
    echo !==
      `${endpoint}?page=${page}&per_page=${pageSize}&start_date=${today} 00:00:00&end_date=9999-12-31 23:59:59&status=publish` ||
    !Number.isSafeInteger(total) ||
    total < 0 ||
    pages !== Math.ceil(total / pageSize) ||
    (cursor && cursor.total !== total) ||
    remaining < 0 ||
    !Array.isArray(events) ||
    events.length !== Math.min(pageSize, remaining)
  )
    throw Error('brotfabrik-programme-envelope');
  const expectedNext =
    page < pages
      ? `${endpoint}?per_page=${pageSize}&start_date=${today}+00%3A00%3A00&end_date=9999-12-31+23%3A59%3A59&status=publish&page=${page + 1}`
      : null;
  if (expectedNext ? next !== expectedNext : next != null)
    throw Error('brotfabrik-programme-continuation');

  const seen = new Set(cursor?.seen);
  /** @type {RowFact[]} */
  const rows = [];
  for (const event of events) {
    const { id } = event;
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1 || seen.has(id))
      throw Error('brotfabrik-invalid-or-repeated-event-id');
    seen.add(id);
    const allDay = event.all_day === true;
    const show = clock(event.start_date, allDay);
    if (show.date && (show.date < scope.from || (scope.to && show.date > scope.to))) continue;
    const end = clock(event.end_date, allDay);
    const venue = event.venue;
    const roomId = venue && !Array.isArray(venue) ? venue.id : undefined;
    const room = roomId === undefined ? null : rooms[roomId];
    if (venue && (!Array.isArray(venue) ? !room : venue.length))
      throw Error('brotfabrik-unregistered-room');
    // WordPress post status 'publish' is not an occurrence lifecycle. Title-only
    // notices are normalized for all venues by the shared snapshot exporter.
    rows.push({
      nativeId: String(id),
      locator: `event:${id}`,
      title:
        typeof event.title === 'string'
          ? helpers.cleanText(helpers.decodeEntities(event.title))
          : '',
      show: event.timezone === 'Europe/Berlin' ? show : { date: '', time: null },
      ...(end.date && end.date >= show.date && { end }),
      room: room ?? null,
      eventUrl: !event.url?.trim()
        ? null
        : /^https:\/\/brotfabrik-berlin\.de\/veranstaltung\/[^\s?#]+$/.test(event.url)
          ? event.url
          : 'about:invalid',
    });
  }
  const hadRows = Boolean(cursor?.hadRows || rows.length);
  const emptyEvidence = !expectedNext && !hadRows;
  return {
    state: expectedNext
      ? { page: page + 1, total, seen: [...seen], url: expectedNext, hadRows }
      : null,
    page: {
      rows,
      links: expectedNext
        ? [{ url: expectedNext, kind: 'page', representation: 'json', reason: null }]
        : [],
      emptyEvidence,
      termination: expectedNext ? null : emptyEvidence ? 'explicit-empty' : 'source-end',
      hydrationMatched: true,
      scopeProven: true,
      locationIds: [...source.servedLocationIds],
      evidenceLocator: '$.events',
    },
  };
}
