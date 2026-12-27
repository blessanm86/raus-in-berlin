const path = '/events';
const feed = 'https://b-flat-berlin.de/events?format=json';
const collectionId = '65ad16a1faeae1144c96f95a';
const hours =
  /^(Doors open:\s*((?:[01]\d|2[0-3]):[0-5]\d))\s*[–—-]?\s*(Concert:\s*((?:[01]\d|2[0-3]):[0-5]\d))$/i;
const changed =
  /^(?:abgesagt|cancelled|canceled|canceld|verschoben|postponed|verlegt|relocated|ausverkauft|sold out)(?:$|\s*[:!—–-])/i;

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
function epoch(value) {
  return typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value < 253402214400000
    ? value
    : null;
}

/** @param {TransitionInput} input @param {TransitionHelpers} helpers @returns {TransitionResult} */
export function transition(input, helpers) {
  const {
    response,
    context: { kind, scope, source, referenceTime },
  } = input;
  if (
    kind !== 'page' ||
    response.url !== feed ||
    !/^application\/json(?:;|$)/i.test(response.contentType ?? '') ||
    response.safePaginationHeaders?.link
  )
    throw Error('b-flat-programme-representation');

  const data = object(JSON.parse(response.body));
  const collection = object(data.collection);
  if (
    collection.id !== collectionId ||
    collection.fullUrl !== path ||
    collection.typeName !== 'events-stacked' ||
    object(data.website).timeZone !== 'Europe/Berlin' ||
    data.calendarView !== false ||
    data.emptyFolder !== false ||
    !Array.isArray(data.upcoming) ||
    !Array.isArray(data.past) ||
    data.empty !== (data.upcoming.length + data.past.length === 0)
  )
    throw Error('b-flat-programme-inventory');

  const dayFormat = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Berlin',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const today = dayFormat.format(Date.parse(referenceTime));
  if (scope.kind !== 'date-bounded' || !scope.from || scope.from < today)
    throw Error('b-flat-upcoming-scope-required');

  const pastDates = data.past.map((value) => epoch(object(value).startDate));
  if (
    pastDates.some(
      (value, index) =>
        value === null ||
        dayFormat.format(value) > today ||
        value > (pastDates[index - 1] ?? Infinity),
    )
  )
    throw Error('b-flat-past-partition');
  const pagination = object(data.pagination);
  const lastPast = pastDates.at(-1);
  // The only audited cursor points into the descending past partition, not upcoming.
  if (
    pagination.pageSize !== collection.pageSize ||
    !Number.isSafeInteger(pagination.pageSize) ||
    Object.keys(pagination).some(
      (key) => !['pageSize', 'nextPage', 'nextPageOffset', 'nextPageUrl'].includes(key),
    ) ||
    (pagination.nextPage === true
      ? !Number.isSafeInteger(pagination.nextPageOffset) ||
        pagination.nextPageUrl !== `${path}?offset=${pagination.nextPageOffset}` ||
        object(data.past.at(-1)).publishOn !== pagination.nextPageOffset ||
        lastPast == null ||
        dayFormat.format(lastPast) >= today
      : (pagination.nextPage !== undefined && pagination.nextPage !== false) ||
        pagination.nextPageUrl !== undefined ||
        pagination.nextPageOffset !== undefined)
  )
    throw Error('b-flat-unresolved-continuation');

  const readers = helpers.createHtmlReaders({
    hidden: (node) =>
      helpers.attr(node, 'hidden') !== undefined || helpers.attr(node, 'aria-hidden') === 'true',
    isBlock: (node) => helpers.tag(node, 'br'),
  });
  /** @type {RowFact[]} */
  const rows = [];
  for (const [partition, items] of /** @type {const} */ ([
    ['upcoming', data.upcoming],
    ['past', data.past],
  ])) {
    for (const [index, value] of items.entries()) {
      const item = object(value);
      const start = epoch(item.startDate);
      const date = start === null ? '' : dayFormat.format(start);
      if (date && (date < scope.from || (scope.to && date > scope.to))) continue;
      if (item.collectionId !== collectionId || item.recordTypeLabel !== 'event')
        throw Error('b-flat-programme-row');

      const id = text(item.id);
      const title = helpers.decodeEntities(text(item.title)).trim();
      const href = text(item.fullUrl);
      const eventUrl = /^\/events\/[^\s/?#\\]+$/.test(href) ? href : href ? 'about:invalid' : null;
      const paragraphs = readers
        .find(helpers.parseHtml(text(item.body)), (node) => /^(?:p|h[1-6])$/.test(node.name ?? ''))
        .map(readers.clean);
      // Event prose overrides a copied tag and the calendar's mis-set AM/PM clock.
      const tags = Array.isArray(item.tags) ? item.tags.map(text) : [];
      const schedule = [...paragraphs, ...tags].map((p) => hours.exec(p)).find((m) => m !== null);
      const notice = [title, ...paragraphs].find((p) => changed.test(p)) ?? null;
      rows.push({
        title,
        locator: `/${partition}/${index}`,
        nativeId: /^[a-f\d]{24}$/.test(id) ? id : null,
        eventUrl,
        occurrenceUrl: eventUrl === 'about:invalid' ? null : eventUrl,
        // The club is the only registered location. Unrecognized room names use host fallback.
        room: null,
        show: { date, time: schedule?.[4] ?? null, rawTimeText: schedule?.[3] ?? null },
        doors: schedule?.[2] ? { date, time: schedule[2], rawTimeText: schedule[1] ?? null } : null,
        rawDateText: start === null ? null : new Date(start).toISOString(),
        noticeText: notice,
      });
    }
  }
  return {
    state: null,
    page: {
      rows,
      links: [],
      termination: rows.length ? 'source-end' : 'explicit-empty',
      emptyEvidence: rows.length === 0,
      hydrationMatched: true,
      scopeProven: true,
      locationIds: [...source.servedLocationIds],
      evidenceLocator: '/upcoming + same-day /past',
    },
  };
}
