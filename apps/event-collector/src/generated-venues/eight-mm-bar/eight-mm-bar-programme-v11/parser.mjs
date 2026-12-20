const programme = 'https://www.8mmbar.de/program';
const list = 'https://www.8mmbar.de/program?view=list&format=json';
const collectionId = '6057a99539ac75765fd9b9e0';
const room = 'location:8mm-bar';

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
function berlinDay(value) {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < 0 ||
    value >= 253402214400000
  )
    return '';
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Berlin',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(value);
}

/** @param {string} month @param {number} offset */
function monthQuery(month, offset) {
  const date = new Date(month + '-01T00:00:00Z');
  date.setUTCMonth(date.getUTCMonth() + offset);
  const name = new Intl.DateTimeFormat('en-US', { month: 'long', timeZone: 'UTC' })
    .format(date)
    .toLowerCase();
  return '?month=' + name + '-' + date.getUTCFullYear() + '&view=calendar';
}

/** @param {unknown} value */
function nativeId(value) {
  const id = text(value);
  return /^[a-f\d]{24}$/.test(id) ? id : '';
}

/** @param {string[]} paragraphs @param {RegExp} pattern @param {string} date @returns {RowClock | null} */
function clock(paragraphs, pattern, date) {
  const matches = paragraphs.flatMap((paragraph) => [...paragraph.matchAll(pattern)]);
  const match = matches[0];
  if (!match?.[1] || !match[2] || matches.some((m) => m[1] !== match[1] || m[2] !== match[2]))
    return null;
  return { date, time: `${match[1].padStart(2, '0')}:${match[2]}`, rawTimeText: match[0].trim() };
}

/** @param {TransitionInput} input @param {TransitionHelpers} helpers @returns {TransitionResult} */
export function transition(input, helpers) {
  const {
    response,
    context: { scope, kind },
  } = input;
  if (
    !/^application\/json(?:;|$)/i.test(response.contentType ?? '') ||
    response.safePaginationHeaders?.link
  )
    throw Error('8mm-programme-representation');
  if (scope.kind !== 'date-bounded' || !scope.from) throw Error('8mm-upcoming-scope-required');
  const data = object(JSON.parse(response.body)),
    collection = object(data.collection),
    pagination = object(data.pagination);
  if (
    collection.id !== collectionId ||
    collection.fullUrl !== '/program' ||
    collection.typeName !== 'events' ||
    object(data.website).timeZone !== 'Europe/Berlin'
  )
    throw Error('8mm-programme-layout');
  const firstMonth = scope.from.slice(0, 7);
  if (kind === 'page') {
    if (
      response.url !== list ||
      data.calendarView !== false ||
      !Array.isArray(data.upcoming) ||
      !Array.isArray(data.past)
    )
      throw Error('8mm-list-layout');
    /** @type {string[]} */
    const pending = [];
    for (const value of data.upcoming) {
      const item = object(value),
        day = berlinDay(item.startDate),
        id = nativeId(item.id);
      if (item.collectionId !== collectionId || !id || !day) throw Error('8mm-list-identity');
      if (day.slice(0, 7) >= firstMonth) pending.push(`${day.slice(0, 7)}/${id}/${item.startDate}`);
    }
    return {
      state: { month: firstMonth, quiet: 0, hasRows: false, pending: [...new Set(pending)] },
      page: {
        rows: [],
        links: [
          {
            url: programme + monthQuery(firstMonth, 0) + '&format=json',
            kind: 'month',
            representation: 'json',
            reason: null,
          },
        ],
        termination: null,
        emptyEvidence: false,
        hydrationMatched: true,
        scopeProven: true,
        locationIds: [],
        evidenceLocator: '/upcoming',
      },
    };
  }

  const state = object(input.state),
    month = text(state.month),
    filterDay = berlinDay(data.monthFilter);
  if (
    kind !== 'month' ||
    response.url !== programme + monthQuery(month, 0) + '&format=json' ||
    data.calendarView !== true ||
    filterDay !== month + '-01' ||
    pagination.nextPageUrl !== monthQuery(month, 1) ||
    pagination.prevPageUrl !== monthQuery(month, -1)
  )
    throw Error('8mm-calendar-month');
  const items = data.items === undefined && data.empty === true ? [] : data.items;
  if (!Array.isArray(items) || data.empty !== (items.length === 0))
    throw Error('8mm-calendar-inventory');
  const pending = Array.isArray(state.pending)
    ? state.pending.filter((value) => typeof value === 'string')
    : [];
  const seen = new Set();
  const readers = helpers.createHtmlReaders({
    hidden: (node) =>
      helpers.attr(node, 'hidden') !== undefined || helpers.attr(node, 'aria-hidden') === 'true',
    isBlock: (node) => helpers.tag(node, 'p') || /^h[1-6]$/.test(node.name ?? ''),
  });
  /** @type {RowFact[]} */
  const rows = [];
  for (const [index, value] of items.entries()) {
    const item = object(value),
      date = berlinDay(item.startDate),
      id = nativeId(item.id);
    if (item.collectionId !== collectionId || item.recordTypeLabel !== 'event')
      throw Error('8mm-calendar-row-layout');
    if (date && date.slice(0, 7) !== month) throw Error('8mm-calendar-row-month');
    if (date && id) seen.add(`${month}/${id}/${item.startDate}`);
    if (date && (date < scope.from || (scope.to && date > scope.to))) continue;
    const title = helpers.cleanText(text(item.title)),
      locator = `/items/${index}`;
    const url = text(item.fullUrl);
    const occurrence = /^\/program\/\d{4}\/\d{1,2}\/\d{1,2}\/[^\s/?#\\]+$/.test(url) ? url : null;
    const rawBody = text(item.body);
    const paragraphs = rawBody
      ? readers
          .find(
            helpers.parseHtml(rawBody),
            (node) => helpers.tag(node, 'p') || /^h[1-6]$/.test(node.name ?? ''),
          )
          .map(readers.clean)
      : [];
    const notice =
      [
        ...paragraphs.map((p) =>
          /^(?:cancelled|canceled|postponed|relocated|sold out|abgesagt|verschoben|verlegt|ausverkauft)(?:$|\s*[:!—–-])/i.test(
            p,
          )
            ? p
            : '',
        ),
        /^(?:cancelled|canceled|postponed|relocated|sold out|abgesagt|verschoben|verlegt|ausverkauft)(?:$|\s*[:!—–-])/i.test(
          title,
        )
          ? title
          : '',
      ].find(Boolean) ?? null;
    // The calendar's hour-long slots are not set times; concert copy labels doors and show separately.
    const show = clock(
      paragraphs,
      /(?:^|\s)show(?:time|s start)?\s*:?\s*((?:[01]?\d|2[0-3]))[.:]([0-5]\d)\b/gi,
      date,
    );
    const doors = clock(
      paragraphs,
      /(?:^|\s)doors\s*:?\s*((?:[01]?\d|2[0-3]))[.:]([0-5]\d)\b/gi,
      date,
    );
    rows.push({
      title,
      locator,
      nativeId: id || null,
      rawDateText: date ? new Date(/** @type {number} */ (item.startDate)).toISOString() : null,
      show: show ?? { date, time: null },
      doors: date ? doors : null,
      room:
        /^8mm bar$/i.test(text(object(item.location).addressTitle)) &&
        !/^(?:relocated|verlegt)\b/i.test(notice ?? '')
          ? room
          : null,
      eventUrl: occurrence ?? (url ? 'about:invalid' : null),
      occurrenceUrl: occurrence,
      noticeText: notice,
    });
  }
  if (pending.some((key) => key.startsWith(month + '/') && !seen.has(key)))
    throw Error('8mm-list-calendar-disagreement');
  const remaining = pending.filter((key) => !key.startsWith(month + '/'));
  const quiet = items.length ? 0 : (typeof state.quiet === 'number' ? state.quiet : 0) + 1;
  const hasRows = state.hasRows === true || rows.length > 0;
  const done = quiet >= 2 && remaining.length === 0;
  const next = new Date(month + '-01T00:00:00Z');
  next.setUTCMonth(next.getUTCMonth() + 1);
  return {
    state: { month: next.toISOString().slice(0, 7), quiet, hasRows, pending: remaining },
    page: {
      rows,
      links: done
        ? []
        : [
            {
              url: programme + monthQuery(month, 1) + '&format=json',
              kind: 'month',
              representation: 'json',
              reason: null,
            },
          ],
      termination: done ? (hasRows ? 'source-end' : 'explicit-empty') : null,
      emptyEvidence: done && !hasRows,
      hydrationMatched: true,
      scopeProven: true,
      locationIds: [room],
      evidenceLocator: done ? '/empty + /monthFilter + /pagination' : '/items',
    },
  };
}
