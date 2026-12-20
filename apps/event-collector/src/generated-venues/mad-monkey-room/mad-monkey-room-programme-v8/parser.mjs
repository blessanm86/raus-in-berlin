const shop = 'https://t.rausgegangen.de/tickets/shop/mad-monkey-2';
const organizer = '30421425692';
const sessions =
  'https://www.eventbrite.de/api/organizer-profile/organizers/30421425692/events-from-date/';
const room = 'location:mad-monkey-room';
const pageSize = 20;
const clubName =
  /^(?:Mad Monkey Room(?: Comedy Club| - Comedy Berlin \| Comedy Club)?|Comedy Club Mad Monkey Room)$/i;
const clubAddress = /^Danziger Str(?:\.|aße)\s+1$/i;
const shopTicket = /^https:\/\/t\.rausgegangen\.de\/tickets\/[a-z0-9-]+$/i;

/** @param {unknown} value @returns {Record<string, unknown>} */
function record(value) {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? /** @type {Record<string, unknown>} */ (value)
    : {};
}

/** @param {unknown} value */
function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/** @param {string} from @param {number} page */
function sessionUrl(from, page) {
  return `${sessions}?from_date=${from}&page=${page}&page_size=${pageSize}&order_by=start_asc&include_started=true`;
}

/** @param {string} date @param {string} from @param {string | null} to */
function outside(date, from, to) {
  const millis = Date.parse(date);
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(date) &&
    Number.isFinite(millis) &&
    new Date(millis).toISOString().slice(0, 10) === date &&
    (date < from || (to !== null && date > to))
  );
}

/** @param {TransitionInput['response']} response @param {TransitionHelpers} helpers @param {string} from @param {string | null} to */
function shopRows(response, helpers, from, to) {
  if (
    !/^text\/html\b/i.test(response.contentType ?? '') ||
    !/<\/html>\s*$/i.test(response.body) ||
    /rel\s*=\s*"?next\b/i.test(response.safePaginationHeaders?.link ?? '')
  )
    throw Error('mad-monkey-shop-representation');
  const { attr, cls, tag } = helpers;
  const { find, one, clean } = helpers.createHtmlReaders({
    hidden: () => false,
    isBlock: (node) => tag(node, 'br'),
  });
  const root = one(
    helpers.parseHtml(response.body),
    (node) => attr(node, 'id') === 'rg-calendar-app',
    'mad-monkey-shop-missing',
  );
  const inventory = one(
    root,
    (node) => cls(node, 'divided') && cls(node, 'items'),
    'mad-monkey-shop-inventory-missing',
  );
  if (
    find(
      root,
      (node) =>
        /\bnext\b/i.test(attr(node, 'rel') ?? '') ||
        cls(node, 'pagination') ||
        attr(node, 'hx-get') !== undefined,
    ).length
  )
    throw Error('mad-monkey-shop-continuation');
  const cards = (inventory.children ?? []).filter((node) => cls(node, 'item'));
  if (!cards.length) throw Error('mad-monkey-shop-cards-missing');
  /** @type {RowFact[]} */
  const rows = [];
  for (const [index, card] of cards.entries()) {
    const heading = find(card, (node) => tag(node, 'a') && cls(node, 'header'))[0];
    const title = heading ? clean(heading) : '';
    const href = heading ? text(attr(heading, 'href')) : '';
    const extra = one(card, (node) => cls(node, 'extra'), 'mad-monkey-shop-card-facts-missing');
    const spans = find(extra, (node) => tag(node, 'span') && attr(node, 'tabindex') === '0').map(
      clean,
    );
    const [stamp = '', second = ''] = spans;
    const match = /\b(\d{2})\.(\d{2})\.(\d{4})\b(?:\s+um\s+(\d{2}:\d{2})\s+Uhr\b)?/.exec(stamp);
    if (!match && /^Gutschein Mad Monkey Room$/i.test(title)) continue; // Undated purchase, not a show.
    const place = match ? second : '';
    if (place && !clubName.test(place)) continue; // The shop can also sell for other venues.
    const date = match ? `${match[3]}-${match[2]}-${match[1]}` : '';
    if (outside(date, from, to)) continue;
    const url = shopTicket.test(href) ? href : null;
    rows.push({
      title,
      locator: url ?? `shop-card-${index + 1}`,
      rawDateText: stamp || null,
      show: { date, time: match?.[4] ?? null },
      room: place ? room : null,
      eventUrl: url ?? (href ? 'about:invalid' : null),
      occurrenceUrl: url,
      ticketUrls: url ? [url] : [],
    });
  }
  return rows;
}

/** @param {TransitionInput} input @param {TransitionHelpers} helpers @returns {TransitionResult} */
export function transition(input, helpers) {
  const {
    response,
    context: { kind, scope, referenceTime },
  } = input;
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(
    Date.parse(referenceTime),
  );
  if (
    kind !== 'page' ||
    scope.kind !== 'date-bounded' ||
    (scope.from !== null && scope.from < today)
  )
    throw Error('mad-monkey-upcoming-scope-required');
  const from = scope.from ?? today;
  const next = (/** @type {number} */ page) => [
    {
      url: sessionUrl(from, page),
      kind: /** @type {const} */ ('page'),
      representation: /** @type {const} */ ('json'),
      reason: null,
    },
  ];
  const verified = { hydrationMatched: true, scopeProven: true, locationIds: [room] };
  if (input.state === null && response.url === shop) {
    const rows = shopRows(response, helpers, from, scope.to);
    return {
      state: { nextPage: 1, hasRows: rows.length > 0, ids: [] },
      page: {
        ...verified,
        rows,
        links: next(1),
        termination: null,
        emptyEvidence: false,
        evidenceLocator: '#rg-calendar-app .divided.items',
      },
    };
  }
  const prior = record(input.state);
  const page = prior.nextPage;
  if (
    typeof page !== 'number' ||
    response.url !== sessionUrl(from, page) ||
    !/^application\/json\b/i.test(response.contentType ?? '')
  )
    throw Error('mad-monkey-session-representation');
  const data = record(JSON.parse(response.body));
  if (
    data.page !== page ||
    data.page_size !== pageSize ||
    typeof data.has_more !== 'boolean' ||
    !Array.isArray(data.events) ||
    data.events.length > pageSize ||
    (data.has_more && data.events.length !== pageSize) ||
    (page > 1 && !data.events.length)
  )
    throw Error('mad-monkey-session-pagination');
  const ids = new Set(Array.isArray(prior.ids) ? prior.ids : []);
  /** @type {RowFact[]} */
  const rows = [];
  for (const value of data.events) {
    const event = record(value);
    const id = text(event.id);
    if (!/^\d+$/.test(id) || ids.has(id) || event.primary_organizer_id !== organizer)
      throw Error('mad-monkey-session-identity');
    ids.add(id);
    const venue = record(event.primary_venue);
    const name = text(venue.name);
    const address = text(record(venue.address).address_1);
    if (
      event.is_online_event === true ||
      (name && !clubName.test(name)) ||
      (address && !clubAddress.test(address))
    )
      continue;
    const date = event.timezone === 'Europe/Berlin' ? text(event.start_date) : '';
    if (outside(date, from, scope.to)) continue;
    const stamp = text(event.start_time);
    const href = text(event.url);
    const url =
      /^https:\/\/www\.eventbrite\.de\/e\/[\w%-]+$/.test(href) && href.endsWith(`-tickets-${id}`)
        ? href
        : null;
    rows.push({
      title: helpers.cleanText(text(event.name)),
      locator: `eventbrite-session-${id}`,
      nativeId: `eventbrite-${id}`,
      rawDateText: date || null,
      show: { date, time: stamp.replace(/^(\d{2}:\d{2}):00$/, '$1') || null },
      room: name || address ? room : null,
      eventUrl: url ?? (href ? 'about:invalid' : null),
      ticketUrls: url ? [url] : [],
      noticeText: event.is_cancelled === true ? 'Abgesagt' : null,
    });
  }
  const hasRows = prior.hasRows === true || rows.length > 0;
  return {
    state: data.has_more ? { nextPage: page + 1, hasRows, ids: [...ids] } : null,
    page: {
      ...verified,
      rows,
      links: data.has_more ? next(page + 1) : [],
      termination: data.has_more ? null : hasRows ? 'source-end' : 'explicit-empty',
      emptyEvidence: !data.has_more && !hasRows,
      evidenceLocator: `eventbrite.events.page-${page}`,
    },
  };
}
