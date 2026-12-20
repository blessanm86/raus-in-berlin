const programme = 'https://pas-berlin.org/programme/list/';
const feed = 'https://pas-berlin.org/wp-json/tribe/events/v1/events';
const main = 'location:pas';
const eventUrl = /^https:\/\/pas-berlin\.org\/event\/[a-z\d-]+\/$/i;
const changeNotice = /\b(?:cancelled|canceled|abgesagt|postponed|verschoben|relocated|verlegt|sold out|ausverkauft)\b/i;
const offsite = /\b(?:off[- ]?site|kallasch|unionstr\.?\s*2)\b|\b(?:venue|location|veranstaltungsort)\s*:/i;
const atPas = /^(?:PAS|Petersburg Art Space|Petersburg Art Space Berlin)(?:\s*\(PAS\))?$/i;

/** @param {unknown} value @returns {Record<string, unknown>} */
function object(value) {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? /** @type {Record<string, unknown>} */ (value) : {};
}

/** @param {unknown} value */
function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/** @param {unknown} value */
function id(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? String(value) : '';
}

/** @param {TransitionInput} input @param {TransitionHelpers} helpers @returns {TransitionResult} */
export function transition(input, helpers) {
  const { response, context: { scope, source } } = input;
  const { attr, cls, findNodes, tag, cleanText, parseHtml, rawNodeText } = helpers;
  if (/\brel\s*=\s*"?next\b/i.test(response.safePaginationHeaders?.link ?? ''))
    throw Error('pas-unresolved-continuation');
  /** @type {TransitionPage} */
  const page = {
    rows: [], links: [], termination: null, emptyEvidence: false, hydrationMatched: true,
    scopeProven: true, locationIds: [], evidenceLocator: 'script[data-js="tribe-events-view-data"]',
  };

  if (response.url === programme && /^text\/html(?:;|$)/i.test(response.contentType ?? '')) {
    const root = parseHtml(response.body);
    const [view, duplicate] = findNodes(root, (n) => tag(n, 'script') && attr(n, 'data-js') === 'tribe-events-view-data');
    if (!view || duplicate) throw Error('pas-programme-layout');
    const model = object(JSON.parse(rawNodeText(view)));
    if (model.slug !== 'list' || model.url !== programme || !Array.isArray(model.events) ||
        model.url_event_date !== false || typeof model.next_url !== 'string')
      throw Error('pas-programme-layout');
    if (model.next_url || findNodes(root, (n) => tag(n, 'a') && cls(n, 'tribe-events-c-nav__next')).length)
      throw Error('pas-unresolved-continuation');
    /** @type {Record<string, [string, string | null]>} */
    const inventory = {};
    for (const card of findNodes(root, (n) => tag(n, 'article') && cls(n, 'tribe-events-calendar-list__event'))) {
      const key = /(?:^|\s)post-([1-9]\d*)(?:\s|$)/.exec(attr(card, 'class') ?? '')?.[1];
      const [date, otherDate] = findNodes(card, (n) => tag(n, 'time') && cls(n, 'tribe-events-calendar-list__event-datetime'));
      const [link, otherLink] = findNodes(card, (n) => tag(n, 'a') && cls(n, 'tribe-events-calendar-list__event-title-link'));
      if (!key || key in inventory || otherDate || otherLink) throw Error('pas-card-layout');
      inventory[key] = [date ? attr(date, 'datetime') ?? '' : '', link ? attr(link, 'href') ?? 'invalid:' : null];
    }
    const keys = model.events.map(id);
    if (keys.some((key) => !(key in inventory)) || new Set(keys).size !== keys.length ||
        Object.keys(inventory).length !== keys.length) throw Error('pas-card-inventory-mismatch');
    if (!keys.length) {
      const empty = findNodes(root, (n) => cls(n, 'tribe-events-c-messages__message--notice'))
        .some((n) => /^(?:There were no results found\.|No upcoming events\.?)$/i.test(cleanText(rawNodeText(n))));
      if (!empty) throw Error('pas-unproven-empty');
      return { state: null, page: { ...page, termination: 'explicit-empty', emptyEvidence: true, locationIds: [...source.servedLocationIds] } };
    }
    page.links.push({ url: feed, kind: 'page', representation: 'json', reason: null });
    return { state: inventory, page };
  }

  if (response.url !== feed || !/^application\/json(?:;|$)/i.test(response.contentType ?? ''))
    throw Error('pas-unexpected-representation');
  const inventory = object(input.state);
  const data = object(JSON.parse(response.body));
  if (!Array.isArray(data.events) || data.total_pages !== 1 || data.next_rest_url ||
      data.total !== data.events.length ||
      data.total !== Object.keys(inventory).length) throw Error('pas-feed-inventory-mismatch');
  const seen = new Set();
  let inScope = false;
  for (const [index, value] of data.events.entries()) {
    const event = object(value), key = id(event.id), card = inventory[key];
    const url = text(event.url), stamp = text(event.start_date);
    const date = stamp.slice(0, 10);
    if (!Array.isArray(card) || seen.has(key) || (card[0] && date && card[0] !== date) ||
        (card[1] && url && card[1] !== url) || typeof event.description !== 'string')
      throw Error('pas-feed-card-mismatch');
    seen.add(key);
    const berlinDate = event.timezone === 'Europe/Berlin' ? date : '';
    if (/^\d{4}-\d{2}-\d{2}$/.test(berlinDate) && scope.kind === 'date-bounded' &&
        ((scope.from && berlinDate < scope.from) || (scope.to && berlinDate > scope.to))) continue;
    inScope = true;
    const description = parseHtml(event.description);
    const reader = helpers.createHtmlReaders({ hidden: (n) => tag(n, 'script') || tag(n, 'style'), isBlock: (n) => tag(n, 'p') || tag(n, 'br') });
    const lines = reader.text(description).split('\n').map(cleanText).filter(Boolean);
    const title = cleanText(text(event.title));
    const venue = object(event.venue);
    const locationName = text(venue.venue);
    const statedPlace = lines.find((line) => offsite.test(line) &&
      !atPas.test(line.replace(/^(?:venue|location|veranstaltungsort)\s*:\s*/i, '')));
    const notice = [title, ...lines].find((line) => changeNotice.test(line)) ?? null;
    if (statedPlace || (locationName && !atPas.test(locationName)) ||
        /\b(?:relocated|verlegt)\b/i.test(notice ?? ''))
      throw Error(`pas-unresolved-location:${key}`);
    const doorsText = lines.map((line) => /\b(?:Doors(?: open)?|Einlass)\s*:?\s*((?:[01]\d|2[0-3]):[0-5]\d)\b/i.exec(line)).find((match) => match);
    const doors = doorsText?.[1];
    const endStamp = /^(\d{4}-\d{2}-\d{2}) ((?:[01]\d|2[0-3]):[0-5]\d):\d{2}$/.exec(text(event.end_date));
    const claimedUrl = url || text(card[1]);
    page.rows.push({
      locator: `/events/${index}`, nativeId: key, title,
      eventUrl: claimedUrl ? (eventUrl.test(claimedUrl) ? claimedUrl : 'invalid:') : null,
      show: { date: berlinDate, time: null }, rawDateText: date || null,
      doors: doors && berlinDate ? { date: berlinDate, time: doors, rawTimeText: doorsText?.[0] ?? null } : null,
      end: berlinDate && endStamp?.[1] && endStamp[2] ? { date: endStamp[1], time: endStamp[2] } : null,
      room: locationName || /\bAufgang II\b/i.test(lines.join(' ')) ? main : null,
      noticeText: notice,
    });
  }
  return {
    state: null,
    page: { ...page, evidenceLocator: '/events', locationIds: [...source.servedLocationIds],
      termination: inScope ? 'source-end' : 'explicit-empty', emptyEvidence: !inScope },
  };
}
