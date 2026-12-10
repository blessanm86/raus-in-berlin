const feed = 'https://comedyclubberlin.com/wp-json/tribe/events/v1/events';
const eventRoute = /^https:\/\/comedyclubberlin\.com\/event\/[a-z0-9-]+\/?$/i;

/** @typedef {{ url: string, page: number, total: number, pages: number, ids: number[], scoped: boolean }} Crawl */
/** @typedef {{ id?: number, title?: unknown, url?: unknown, start_date?: unknown, timezone?: unknown, venue?: { id?: number } | [] | null }} Event */

/** @param {TransitionInput} input @param {TransitionHelpers} helpers @returns {TransitionResult} */
export function transition(
  { response, state, context: { scope, referenceTime, source } },
  { cleanText, decodeEntities },
) {
  const previous = /** @type {Crawl | null} */ (state);
  const number = previous?.page ?? 1;
  if (
    response.url !== (previous?.url ?? feed) ||
    !/^application\/json(?:;|$)/i.test(response.contentType ?? '')
  )
    throw Error('cosmic-programme-representation');
  const {
    events,
    total,
    total_pages: pages,
    next_rest_url: next,
  } = /** @type {{ events?: Event[], total: number, total_pages: number, next_rest_url?: unknown }} */ (
    JSON.parse(response.body) ?? {}
  );
  if (
    !Array.isArray(events) ||
    !Number.isSafeInteger(total) ||
    total < 0 ||
    !Number.isSafeInteger(pages) ||
    (total === 0 ? pages !== 0 : pages < number || !events.length) ||
    (previous && (total !== previous.total || pages !== previous.pages))
  )
    throw Error('cosmic-programme-inventory');

  const ids = new Set(previous?.ids);
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Berlin',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(Date.parse(referenceTime));
  /** @type {RowFact[]} */
  const rows = [];
  for (const [index, event] of events.entries()) {
    const id = event?.id;
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1 || ids.has(id))
      throw Error('cosmic-programme-occurrence-id');
    ids.add(id);

    const dateText =
      typeof event.start_date === 'string'
        ? (/^(\d{4}-\d{2}-\d{2}) \d{2}:\d{2}:\d{2}$/.exec(event.start_date)?.[1] ?? '')
        : '';
    const stamp = new Date(dateText);
    const date =
      event.timezone === 'Europe/Berlin' &&
      /^\d{4}-\d{2}-\d{2}$/.test(dateText) &&
      Number.isFinite(+stamp) &&
      stamp.toISOString().slice(0, 10) === dateText
        ? dateText
        : '';
    if (
      date &&
      (date < today ||
        (scope.kind === 'date-bounded' &&
          ((scope.from && date < scope.from) || (scope.to && date > scope.to))))
    )
      continue;

    const locator = `/events/${index}`;
    const venue = event.venue;
    const title = typeof event.title === 'string' ? cleanText(decodeEntities(event.title)) : '';
    if (
      (venue != null &&
        !(Array.isArray(venue) && venue.length === 0) &&
        (Array.isArray(venue) || venue.id !== 111)) ||
      /^(?:verlegt|relocated)\b/i.test(title)
    )
      throw Error(`cosmic-unresolved-location:${locator}`);

    rows.push({
      title,
      locator,
      nativeId: String(id),
      show: { date, time: null },
      rawDateText: dateText || null,
      room: venue && !Array.isArray(venue) ? 'location:cosmic-comedy' : null,
      eventUrl:
        event.url == null || event.url === ''
          ? null
          : typeof event.url === 'string' && eventRoute.test(event.url)
            ? event.url
            : 'about:invalid',
    });
  }

  const more = number < pages;
  if (more ? ids.size >= total : ids.size !== total) throw Error('cosmic-programme-count-mismatch');
  let continuation = null;
  if (more) {
    if (
      typeof next !== 'string' ||
      !next.startsWith(`${feed}/?`) ||
      next
        .split('?')[1]
        ?.split('&')
        .filter((part) => part.startsWith('page='))
        .join() !== `page=${number + 1}`
    )
      throw Error('cosmic-programme-continuation');
    continuation = next;
  } else if (next != null) throw Error('cosmic-programme-continuation');

  const scoped = previous?.scoped || rows.length > 0;
  return {
    state: continuation
      ? { url: continuation, page: number + 1, total, pages, ids: [...ids], scoped }
      : null,
    page: {
      rows,
      links: continuation
        ? [{ url: continuation, kind: 'page', representation: 'json', reason: null }]
        : [],
      termination: more ? null : scoped ? 'source-end' : 'explicit-empty',
      emptyEvidence: !more && !scoped,
      hydrationMatched: true,
      scopeProven: true,
      locationIds: [...source.servedLocationIds],
      evidenceLocator: '/events',
    },
  };
}
