const site = 'https://www.so36.com';
const programme = 'https://www.so36.com/tickets';
const feed = 'https://www.so36.com/tickets.json';
const main = 'location:so36';

/** @param {unknown} value @returns {Record<string, unknown>} */
function object(value) {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? /** @type {Record<string, unknown>} */ (value) : {};
}

/** @param {unknown} value */
function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/** @param {string} path */
function productId(path) {
  return /^\/produkte\/([1-9]\d*)-[a-z\d-]+$/.exec(path)?.[1];
}

/** @param {string} date @param {TransitionScope} scope */
function inScope(date, scope) {
  return scope.kind !== 'date-bounded' ||
    ((!scope.from || date >= scope.from) && (!scope.to || date <= scope.to));
}

/** @param {string} date */
function validDate(date) {
  const value = new Date(date);
  return /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(value.getTime()) &&
    value.toISOString().slice(0, 10) === date;
}

/** @param {TransitionPage} page @param {readonly (readonly [string, string])[]} pending @param {boolean} positive */
function advance(page, pending, positive) {
  if (pending[0]) {
    // A required membership check can legitimately return no SO36 performance.
    page.links.push({ url: pending[0][0], kind: 'page', representation: 'html', reason: null });
  } else {
    page.emptyEvidence = !positive;
    page.termination = positive ? 'source-end' : 'explicit-empty';
    page.locationIds = [main];
  }
  return { state: { pending, positive }, page };
}

/** @param {TransitionInput} input @param {TransitionHelpers} helpers @returns {TransitionResult} */
export function transition(input, helpers) {
  const { response, context: { scope } } = input;
  /** @type {TransitionPage} */
  const page = {
    rows: [], links: [], termination: null, emptyEvidence: false, hydrationMatched: true,
    scopeProven: true, locationIds: [], evidenceLocator: '/products',
  };
  if (response.safePaginationHeaders && Object.keys(response.safePaginationHeaders).length)
    throw Error('so36-unexpected-pagination');

  if (response.url === programme && /^text\/html(?:;|$)/i.test(response.contentType ?? '')) {
    const doc = helpers.parseHtml(response.body);
    const [menu, duplicate] = helpers.findNodes(doc, (n) => helpers.attr(n, 'id') === 'menu');
    if (!menu || duplicate || !helpers.findNodes(doc, (n) => helpers.tag(n, 'script') &&
      /^\/assets\/toaster_frontend\/shop\/product_listing\/application-[a-f\d]+\.js$/.test(helpers.attr(n, 'src') ?? '')).length ||
      !helpers.findNodes(doc, (n) => helpers.cls(n, 'isotope-container') &&
        (helpers.attr(n, 'data-bind') ?? '').includes('foreach: {data: list')).length)
      throw Error('so36-programme-layout');
    const [list, extra] = helpers.findNodes(menu, (n) => helpers.tag(n, 'ul') && helpers.cls(n, 'hidden'));
    if (!list || extra) throw Error('so36-navigation-layout');
    /** @type {Record<string, readonly [string, string]>} */
    const inventory = {};
    for (const link of helpers.findNodes(list, (n) => helpers.tag(n, 'a'))) {
      const path = helpers.attr(link, 'href') ?? '', id = productId(path);
      const stamp = /\s(\d{2})\.(\d{2})\.(\d{4})$/.exec(helpers.attr(link, 'title') ?? '');
      const date = stamp ? `${stamp[3]}-${stamp[2]}-${stamp[1]}` : '';
      if (!id || !validDate(date) || id in inventory) throw Error('so36-navigation-entry');
      inventory[id] = [path, date];
    }
    page.evidenceLocator = '#menu ul.hidden';
    page.links.push({ url: feed, kind: 'page', representation: 'json', reason: null });
    return { state: inventory, page };
  }

  const inventory = object(input.state);
  if (response.url === feed && /^application\/json(?:;|$)/i.test(response.contentType ?? '')) {
    const snapshot = object(JSON.parse(response.body));
    if (!Array.isArray(snapshot.products) || Object.keys(snapshot).sort().join(',') !==
      'brands,categories,cities,locale,locations,merchants,products,tags')
      throw Error('so36-feed-layout');
    const seen = new Set();
    for (const [index, value] of snapshot.products.entries()) {
      const item = object(value);
      const id = typeof item.id === 'number' && Number.isSafeInteger(item.id) ? String(item.id) : '';
      const nav = inventory[id];
      const path = text(item.url), date = text(item.valid_start_on), dateValid = validDate(date);
      if (item.type !== 'Ticket' || !Array.isArray(nav) || typeof nav[0] !== 'string' ||
        (dateValid && date !== nav[1]) || (productId(path) && path !== nav[0]))
        throw Error('so36-products-disagree-with-navigation');
      seen.add(id);
      const hasRange = Boolean(dateValid && item.valid_end_on && item.valid_end_on !== date);
      const endDate = text(item.valid_end_on);
      const validRange = hasRange && validDate(endDate) && endDate > date;
      const overlaps = validRange && scope.kind === 'date-bounded' &&
        (!scope.from || endDate >= scope.from) && (!scope.to || date <= scope.to);
      if (!overlaps && !inScope(dateValid ? date : text(nav[1]), scope)) continue;
      if (hasRange && !validRange)
        throw Error('so36-unsupported-multi-date-ticket');
      const locations = item.location_ids;
      if (locations != null && (!Array.isArray(locations) || locations.length > 1))
        throw Error('so36-unsupported-location-shape');
      const location = Array.isArray(locations) ? locations[0] : null;
      const status = text(item.sold_out_status);
      const notice = ['rescheduled', 'cancelled', 'canceled', 'postponed'].includes(status)
        ? helpers.cleanText([text(item.sold_out_status_text), text(item.subtitle)].filter(Boolean).join(' — '))
        : null;
      const relocated = Boolean(notice && /^Verlegt\b/.test(notice));
      if (location != null && location !== 4153 && !relocated)
        throw Error('so36-unrecognized-explicit-location');
      const unresolvedMove = relocated && location !== 33878;
      const start = text(item.time_begin) || null, doors = text(item.time_open);
      const productUrl = productId(path) ? site + path : null;
      page.rows.push({
        locator: `/products/${index}`, nativeId: id, title: helpers.cleanText(text(item.title)),
        // Ticket validity and the original slot of an unresolved move do not prove a performance date.
        // Keep each ambiguous product visible to the host's required-field and row-drop gates.
        show: { date: unresolvedMove || validRange ? '' : date, time: start, rawTimeText: start },
        doors: doors ? { date, time: doors, rawTimeText: doors } : null,
        rawDateText: text(item.date_label) || date || null,
        eventUrl: productUrl ?? (path ? 'invalid:' : null),
        occurrenceUrl: path ? null : site + nav[0],
        ticketUrls: productUrl ? [productUrl] : [],
        room: location === 4153 ? main : null,
        noticeText: notice,
      });
    }
    /** @type {[string, string][]} */
    const pending = [];
    for (const [id, nav] of Object.entries(inventory)) {
      if (!Array.isArray(nav) || typeof nav[0] !== 'string' || typeof nav[1] !== 'string')
        throw Error('so36-navigation-entry');
      if (seen.has(id) || !inScope(nav[1], scope)) continue;
      pending.push([site + nav[0], nav[1]]);
    }
    return advance(page, pending, page.rows.length > 0);
  }

  if (!Array.isArray(inventory.pending)) throw Error('so36-unexpected-detail');
  const pending = /** @type {[string, string][]} */ (inventory.pending);
  const current = pending[0];
  const expectedDate = current?.[1];
  const id = productId(response.url.slice(site.length));
  if (!id || response.url !== current?.[0] || !expectedDate ||
    !/^text\/html(?:;|$)/i.test(response.contentType ?? '')) throw Error('so36-detail-response');
  const doc = helpers.parseHtml(response.body);
  const [event, extra] = helpers.findNodes(doc, (n) => helpers.cls(n, 'pdp') && helpers.cls(n, `product-${id}`));
  if (!event || extra) throw Error('so36-detail-identity');
  const find = (/** @type {string} */ prop) => helpers.findNodes(event, (n) => helpers.attr(n, 'itemprop') === prop);
  const [heading] = helpers.findNodes(event, (n) => helpers.tag(n, 'h1'));
  const [name] = heading ? helpers.findNodes(heading, (n) => helpers.attr(n, 'itemprop') === 'name') : [];
  const [date, duplicateDate] = find('startDate');
  const [url] = find('url');
  const [location] = find('location');
  const locationId = /(?:^|\s)location-(\d+)(?:\s|$)/.exec(helpers.attr(event, 'class') ?? '')?.[1];
  if (!name || !date || duplicateDate || helpers.attr(date, 'content') !== expectedDate || !url ||
    helpers.attr(url, 'content') !== response.url || !location || !locationId)
    throw Error('so36-detail-required-facts');
  const [place, extraPlace] = helpers.findNodes(location, (n) => helpers.attr(n, 'itemprop') === 'name');
  const placeName = place && helpers.cleanText(helpers.rawNodeText(place));
  if (extraPlace || !placeName) throw Error('so36-detail-location');
  page.evidenceLocator = `.pdp.product-${id} [itemprop=location]`;
  if (locationId === '33168' && placeName === 'Hole44')
    return advance(page, pending.slice(1), inventory.positive === true);
  if (locationId !== '4153' || placeName !== 'SO36') throw Error('so36-detail-location');
  const [clock] = helpers.findNodes(event, (n) => helpers.cls(n, 'inside') &&
    helpers.findNodes(n, (child) => helpers.cls(child, 'fa-clock-o')).length > 0);
  const clocks = clock ? helpers.cleanText(helpers.rawNodeText(clock)) : '';
  const start = /\bBeginn:\s*(\d{2}:\d{2})/.exec(clocks)?.[1] ?? null;
  const doors = /\bEinlass:\s*(\d{2}:\d{2})/.exec(clocks)?.[1] ?? null;
  page.evidenceLocator = `.pdp.product-${id}`;
  page.rows.push({
    locator: page.evidenceLocator, nativeId: id, title: helpers.cleanText(helpers.rawNodeText(name)),
    show: { date: expectedDate, time: start, rawTimeText: start },
    doors: doors ? { date: expectedDate, time: doors, rawTimeText: doors } : null,
    rawDateText: helpers.cleanText(helpers.rawNodeText(date)),
    eventUrl: response.url, ticketUrls: [response.url], room: main,
  });
  return advance(page, pending.slice(1), true);
}
