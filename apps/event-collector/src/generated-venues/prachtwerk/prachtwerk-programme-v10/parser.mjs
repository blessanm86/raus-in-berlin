const programme = 'https://www.prachtwerkberlin.com/live-music-events';
const loader = 'https://www.sociablekit.com/app/embed/facebook-events/widget.js';
const feed = 'https://data.accentapi.com/feed/35219.json';
const room = 'location:prachtwerk';

/** @param {unknown} value @returns {Record<string, unknown>} */
function object(value) {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? /** @type {Record<string, unknown>} */ (value)
    : {};
}

/** @param {unknown} value */
function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/** @param {unknown} value */
function date(value) {
  const day = text(value);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const parsed = new Date(day);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === day
    ? day
    : null;
}

/** @param {unknown} value */
function time(value) {
  const match = /^(1[0-2]|[1-9]):([0-5]\d)\s*([ap]m)$/i.exec(text(value));
  if (!match) return null;
  const hour = Number(match[1]) % 12 + (match[3]?.toLowerCase() === 'pm' ? 12 : 0);
  return `${String(hour).padStart(2, '0')}:${match[2]}`;
}

/** @param {unknown} value */
function link(value) {
  const url = text(value).replace(/([?&])fbclid=[^&]*(?:&|$)/, '$1').replace(/[?&]$/, '');
  return /^https?:\/\/[a-z\d-]+(?:\.[a-z\d-]+)+(?:[/?#][^\s\\]*)?$/i.test(url) ? url : null;
}

/** @param {TransitionInput} input @param {TransitionHelpers} helpers @returns {TransitionResult} */
export function transition(input, helpers) {
  const { response, context: { scope } } = input;
  if (response.url === programme && /^text\/html(?:;|$)/i.test(response.contentType ?? '')) {
    const document = helpers.parseHtml(response.body);
    const [main, other] = helpers.findNodes(document, (n) => helpers.tag(n, 'main'));
    if (!main || other) throw Error('prachtwerk-programme-layout');
    const [mount, extra] = helpers.findNodes(main, (n) => helpers.cls(n, 'sk-fb-event'));
    if (!mount || extra || helpers.attr(mount, 'data-embed-id') !== '35219' ||
        !helpers.findNodes(main, (n) => helpers.tag(n, 'script') && helpers.attr(n, 'src') === loader).length)
      throw Error('prachtwerk-widget-layout');
    return { state: null, page: { rows: [], links: [{ url: feed, kind: 'page', representation: 'json', reason: null }], termination: null, emptyEvidence: false, hydrationMatched: true, scopeProven: true, locationIds: [], evidenceLocator: 'main .sk-fb-event[data-embed-id="35219"]' } };
  }
  if (response.url !== feed || !/^application\/json(?:;|$)/i.test(response.contentType ?? ''))
    throw Error('prachtwerk-feed-response');

  const data = object(JSON.parse(response.body)), settings = object(data.settings), solution = object(data.solution_info);
  if (!Array.isArray(data.events) || settings.embed_id !== '35219' ||
      settings.fb_page_id !== '1405876992987330' || settings.timezone !== 'Europe/Berlin' ||
      settings.predefined_search_keyword !== '' || solution.show_feed !== 'true' ||
      ('next' in data || 'pagination' in data || response.safePaginationHeaders?.link))
    throw Error('prachtwerk-feed-layout');

  const excluded = new Set(text(settings.excluded_posts).split(',').map((id) => id.trim()).filter(Boolean));
  /** @type {RowFact[]} */
  const rows = [];
  for (const [index, value] of data.events.entries()) {
    const event = object(value), eventId = text(event.event_id), slotId = text(event.event_time_id) || eventId;
    if (excluded.has(eventId) || excluded.has(slotId)) continue;
    const day = date(event.start_date_raw);
    if (day && scope.kind === 'date-bounded' && ((scope.from && day < scope.from) || (scope.to && day > scope.to))) continue;
    const title = helpers.cleanText(text(event.name));
    const locator = `/events/${index}`;
    // Until BLE-441, fail visibly rather than silently dropping a malformed row.
    if (!title || !day) throw Error('prachtwerk-required-row-field');
    const start = event.start_time_display === 'true' ? time(event.start_time) : null;
    const endDay = date(event.end_date_raw), endTime = event.end_time_display === 'true' ? time(event.end_time) : null;
    const end = endDay && endTime && (endDay > day || (endDay === day && start && endTime > start))
      ? { date: endDay, time: endTime, rawTimeText: text(event.end_time) }
      : null;
    const eventUrl = link(event.html_link) ?? (/^\d+$/.test(eventId) ? `https://www.facebook.com/events/${eventId}` : programme);
    const ticketUrl = link(event.ticket_uri);
    rows.push({
      title, locator, rawDateText: day,
      show: { date: day, time: start, rawTimeText: start ? text(event.start_time) : null },
      end, room, nativeId: /^\d+$/.test(slotId) ? slotId : null,
      eventUrl, ticketUrls: ticketUrl ? [ticketUrl] : [], noticeText: text(event.event_status) || null,
    });
  }
  const empty = rows.length === 0;
  return { state: null, page: { rows, links: [], termination: empty ? 'explicit-empty' : 'source-end', emptyEvidence: empty, hydrationMatched: true, scopeProven: true, locationIds: [room], evidenceLocator: '/events' } };
}
