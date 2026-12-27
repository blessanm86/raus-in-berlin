const origin = 'https://www.thewallcomedy.com';
const programme = 'https://www.thewallcomedy.com/venues/thewallcomedy/events/';
const partial = '/venues/a6448e5e-ee32-46be-afaa-a47895adc48a/partials/events/?page=';
const room = 'location:the-wall-comedy';
const cancelPrefix = /^\s*[[(]?\s*(abgesagt|fällt\s+aus|faellt\s+aus|cancelled|canceled)\s*(?:[\])]|[:!–—-]+)\s*/i;
const cancelSuffix = /\s*(?:\(|\[|[-–—:]\s*|\s+)(abgesagt|fällt\s+aus|faellt\s+aus|cancelled|canceled)\s*[\])!.]?\s*$/i;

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

/** @param {string} href */
function eventPath(href) {
  return /^(?:https:\/\/(?:www\.thewallcomedy\.com|thewallcomedy\.com|spotagig\.eu))?(\/events\/[\w%-]+\/)$/i.exec(href)?.[1];
}

/** @param {string} copy @param {RegExp} pattern @param {string} date @returns {RowClock | null} */
function clock(copy, pattern, date) {
  const times = new Set();
  for (const match of copy.matchAll(pattern)) {
    const hour = Number(match[1]);
    const minute = match[2] ?? '00';
    const meridiem = match[3]?.toLowerCase();
    if (meridiem ? hour < 1 || hour > 12 : hour > 23 || !match[2]) continue;
    times.add(`${String(meridiem ? (hour % 12) + (meridiem === 'pm' ? 12 : 0) : hour).padStart(2, '0')}:${minute}`);
  }
  const [time] = times;
  return date && times.size === 1 && time ? { date, time } : null;
}

/** @param {TransitionInput} input @param {TransitionHelpers} helpers @returns {TransitionResult} */
export function transition(input, helpers) {
  const { response, context: { kind, scope, referenceTime } } = input;
  const { attr, cls, tag, rawNodeText } = helpers;
  const { find, one, clean } = helpers.createHtmlReaders({ hidden: () => false, isBlock: (n) => tag(n, 'p') || tag(n, 'br') });
  const prior = object(input.state);
  const page = typeof prior.page === 'number' ? prior.page + 1 : 1;
  if (kind !== 'page' || response.url !== (page === 1 ? programme : origin + partial + page) ||
      !/^text\/html\b/i.test(response.contentType ?? '') ||
      /rel\s*=\s*"?next\b/i.test(response.safePaginationHeaders?.link ?? '') ||
      !(page === 1 ? /<\/html>\s*$/i : /<\/div>\s*$/i).test(response.body)) {
    throw Error('the-wall-comedy-programme-representation');
  }
  const berlinDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' });
  if (scope.kind !== 'date-bounded' || !scope.from || scope.from < berlinDay.format(Date.parse(referenceTime)))
    throw Error('the-wall-comedy-upcoming-scope-required');

  const doc = helpers.parseHtml(response.body);
  const list = page === 1
    ? one(doc, (n) => tag(n, 'section') && attr(n, 'id') === 'showtimes', 'the-wall-comedy-programme-missing')
    : doc;
  const cards = find(list, (n) => cls(n, 'event-card'));
  const [next, extraNext] = find(list, (n) => cls(n, 'infinite-scroll-trigger') || attr(n, 'hx-get') !== undefined || attr(n, 'rel') === 'next');
  const nextPath = partial + (page + 1);
  if (extraNext || (next && (!cls(next, 'infinite-scroll-trigger') || attr(next, 'hx-get') !== nextPath || attr(next, 'hx-trigger') !== 'revealed')))
    throw Error('the-wall-comedy-continuation');
  const explicitEmpty = page === 1 && !next && /^Coming up\s+No upcoming events\.?$/i.test(clean(list));
  if (!cards.length && !explicitEmpty) throw Error('the-wall-comedy-inventory-missing');
  // The partial has no outer envelope. A terminal card must retain the real fragment tail.
  if (page > 1 && !next && !/<\/script>\s*<\/div>\s*<\/div>\s*$/i.test(response.body))
    throw Error('the-wall-comedy-partial-tail');

  const seen = new Set(Array.isArray(prior.keys) ? prior.keys : []);
  /** @type {RowFact[]} */
  const rows = [];
  for (const [index, card] of cards.entries()) {
    const script = one(card, (n) => tag(n, 'script') && attr(n, 'type') === 'application/ld+json', 'the-wall-comedy-event-schema');
    const event = object(JSON.parse(rawNodeText(script)));
    if (event['@type'] !== 'Event') throw Error('the-wall-comedy-event-schema');
    const stamp = text(event.startDate);
    const datePart = /^(\d{4}-\d{2}-\d{2})(?:T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?(Z|[+-]\d{2}:\d{2})?)?$/.exec(stamp);
    const calendarDay = datePart?.[1] ?? '';
    const midnight = Date.parse(calendarDay);
    const instant = datePart?.[2] ? Date.parse(stamp) : midnight;
    const date = Number.isFinite(midnight) && Number.isFinite(instant) && new Date(midnight).toISOString().slice(0, 10) === calendarDay
      ? (datePart?.[2] ? berlinDay.format(instant) : calendarDay)
      : '';
    const anchor = find(card, (n) => tag(n, 'a') && cls(n, 'event-date-col'))[0];
    const href = anchor ? text(attr(anchor, 'href')) : '';
    const schemaUrl = text(event.url);
    const path = eventPath(href || schemaUrl);
    const url = path ? origin + path : null;
    if (path) {
      const key = helpers.sha256(path);
      if (seen.has(key)) throw Error('the-wall-comedy-repeated-event');
      seen.add(key);
    }
    if (date && (date < scope.from || (scope.to && date > scope.to))) continue;

    const heading = find(card, (n) => tag(n, 'h5') && cls(n, 'card-title'))[0];
    const rawTitle = (heading && clean(heading)) || helpers.cleanText(text(event.name));
    const prefix = cancelPrefix.exec(rawTitle);
    const suffix = !prefix && cancelSuffix.exec(rawTitle);
    const marker = prefix?.[1] || (suffix && suffix[1]);
    const title = (prefix ? rawTitle.slice(prefix[0].length) : suffix ? rawTitle.slice(0, suffix.index) : rawTitle).trim();
    const status = text(event.eventStatus).split('/').pop();
    const place = object(event.location);
    const name = text(place.name);
    const street = text(object(place.address).streetAddress);
    if ((name && !/^The Wall Comedy(?: Club)?$/i.test(name)) ||
        (street && !/^Grünberger Str(?:aße|\.)?\s+84$/i.test(street)))
      throw Error('the-wall-comedy-unregistered-location');

    // The card and structured clock can represent admission; use only explicitly labelled show/doors times.
    const copy = helpers.cleanText(text(event.description));
    const show = clock(copy, /\b(?:show(?:time|\s+starts?)?|time|beginn)\s*:?\s*(\d{1,2})(?:\s*[:.]\s*([0-5]\d))?\s*(am|pm)?\b/gi, date);
    const doors = clock(copy, /\b(?:doors?(?:\s+open)?|einlass)\s*:?\s*(\d{1,2})(?:\s*[:.]\s*([0-5]\d))?\s*(am|pm)?\b/gi, date);
    rows.push({
      title,
      locator: path ?? `page-${page}-card-${index + 1}`,
      rawDateText: stamp || null,
      show: show ?? { date, time: null },
      doors,
      eventUrl: url ?? (href || schemaUrl ? 'about:invalid' : null),
      occurrenceUrl: url,
      room: name || street ? room : null,
      noticeText: marker ? `Cancelled — ${marker}` : status === 'EventCancelled' ? 'Cancelled' : status === 'EventPostponed' ? 'Postponed' : null,
    });
  }
  const hasRows = prior.hasRows === true || rows.length > 0;
  return {
    state: next ? { page, keys: [...seen], hasRows } : null,
    page: {
      rows,
      links: next ? [{ url: origin + nextPath, kind: 'page', representation: 'html', reason: null }] : [],
      termination: next ? null : hasRows ? 'source-end' : 'explicit-empty',
      emptyEvidence: !next && !hasRows,
      hydrationMatched: true,
      scopeProven: true,
      locationIds: [room],
      evidenceLocator: page === 1 ? '#showtimes' : `.event-card:page-${page}`,
    },
  };
}
