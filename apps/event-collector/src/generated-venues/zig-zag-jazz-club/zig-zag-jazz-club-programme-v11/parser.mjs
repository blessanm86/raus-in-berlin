const path = '/program-mai';
const feed = 'https://www.zigzag-jazzclub.berlin/program-mai?view=list&format=json';
const collectionId = '553d7a5ae4b04c98280ce456';
const main = 'location:zig-zag-jazz-club';
const hall = 'location:zig-zag-hall';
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
  return typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value < 253402214400000
    ? new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Europe/Berlin',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(value)
    : '';
}

/** @param {string} value */
function clock(value) {
  const match = /^(\d{1,2})(?::([0-5]\d))?$/.exec(value);
  return match?.[1] && Number(match[1]) < 24
    ? `${match[1].padStart(2, '0')}:${match[2] ?? '00'}`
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
    throw Error('zig-zag-programme-representation');

  const data = object(JSON.parse(response.body));
  const collection = object(data.collection);
  if (
    collection.id !== collectionId ||
    collection.fullUrl !== path ||
    collection.typeName !== 'events' ||
    object(data.website).timeZone !== 'Europe/Berlin' ||
    data.calendarView !== false ||
    data.emptyFolder !== false ||
    !Array.isArray(data.upcoming) ||
    !Array.isArray(data.past) ||
    data.empty !== (data.upcoming.length + data.past.length === 0)
  )
    throw Error('zig-zag-programme-inventory');

  const today = berlinDay(Date.parse(referenceTime));
  if (scope.kind !== 'date-bounded' || !scope.from || scope.from < today)
    throw Error('zig-zag-upcoming-scope-required');

  const pagination = object(data.pagination);
  const lastPast = object(data.past.at(-1));
  const lastPastDay = berlinDay(lastPast.startDate);
  // Squarespace's offset is the publication stamp of the last item in the past list,
  // not a cursor for the upcoming list. Do not stop inside a same-day past partition.
  if (
    Object.keys(pagination).some(
      (key) => !['pageSize', 'nextPage', 'nextPageOffset', 'nextPageUrl'].includes(key),
    ) ||
    (pagination.nextPage === true
      ? typeof pagination.nextPageOffset !== 'number' ||
        !Number.isSafeInteger(pagination.nextPageOffset) ||
        pagination.nextPageUrl !== `${path}?offset=${pagination.nextPageOffset}` ||
        lastPast.publishOn !== pagination.nextPageOffset ||
        !lastPastDay ||
        lastPastDay >= today
      : (pagination.nextPage !== undefined && pagination.nextPage !== false) ||
        pagination.nextPageUrl !== undefined ||
        pagination.nextPageOffset !== undefined)
  )
    throw Error('zig-zag-unresolved-continuation');

  const html = helpers.createHtmlReaders({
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
      const date = berlinDay(item.startDate);
      if (partition === 'past' && (!date || date > today)) throw Error('zig-zag-past-partition');
      if (date && (date < scope.from || (scope.to && date > scope.to))) continue;
      if (item.collectionId !== collectionId || item.recordTypeLabel !== 'event')
        throw Error('zig-zag-programme-row');

      const id = text(item.id);
      const title = helpers.decodeEntities(text(item.title)).trim();
      const locator = `/${partition}/${index}`;
      const href = text(item.fullUrl);
      const eventUrl = /^\/program-mai\/[^\s/?#\\]+$/.test(href)
        ? href
        : href
          ? 'about:invalid'
          : null;
      const doc = helpers.parseHtml(text(item.body));
      const paragraphs = html
        .find(doc, (node) => /^(?:p|h[1-6])$/.test(node.name ?? ''))
        .map(html.clean);
      const location = object(item.location);
      const labels = [
        text(location.addressTitle),
        text(location.addressLine1),
        ...paragraphs.flatMap(
          (p) => /\b(?:Location|Veranstaltungsort)\s*:\s*(.+)/i.exec(p)?.[1] ?? [],
        ),
      ].filter(Boolean);
      const place = labels.join(' ');
      const hallHeading = /^zig zag hall\s*:/i.test(title);
      const hallLocation = /\b(?:zig zag hall|euref-campus\s+26)\b/i.test(place);
      const atHall = hallHeading || hallLocation;
      const atClub = /\b(?:zig zag jazz\s*club|hauptstr(?:aße|\.)?\s+89)\b/i.test(place);
      const venueNotice = paragraphs.find((p) =>
        /^(?:Wichtige Information zum Veranstaltungsort|Important venue information)\b/i.test(p),
      );
      const notice =
        [title, ...paragraphs].find((p) =>
          /^(?:abgesagt|cancelled|canceled|verschoben|postponed|verlegt|relocated|ausverkauft|sold out)(?:$|\s*[:!—–-])/i.test(
            p,
          ),
        ) ??
        venueNotice ??
        null;
      const unresolvedRoom =
        (atHall && atClub) ||
        (labels.length > 0 && !hallLocation && !atClub) ||
        (!atHall && !atClub && venueNotice !== undefined);
      // Unknown room labels use the host fallback, but never infer the destination of an explicit move.
      if ((unresolvedRoom || (!atHall && !atClub)) && /^(?:verlegt|relocated)\b/i.test(notice ?? ''))
        throw Error('zig-zag-unresolved-room');

      const starts = paragraphs.flatMap((p) =>
        [...p.matchAll(/\bBeginn\s*:?\s*(\d{1,2}(?::[0-5]\d)?)\s*Uhr\b/gi)].flatMap((m) => {
          const time = clock(m[1] ?? '');
          if (!time) return [];
          const after = p.slice((m.index ?? 0) + m[0].length).split(/\bBeginn\b/i)[0] ?? '';
          const doors = /\bEinlass\s*:?\s*(?:ab\s*)?(\d{1,2}(?::[0-5]\d)?)\s*Uhr\b/i.exec(after);
          const doorTime = clock(doors?.[1] ?? '');
          const slot = /([12])\s*\.\s*(?:erste|zweite)\s+Veranstaltung\s*$/i.exec(
            p.slice(0, m.index),
          )?.[1];
          return [
            {
              show: { date, time, rawTimeText: m[0] },
              doors: doors && doorTime ? { date, time: doorTime, rawTimeText: doors[0] } : null,
              slot,
            },
          ];
        }),
      );
      const shows = [...new Map(starts.map((start) => [start.show.time, start])).values()].sort(
        (a, b) => (a.slot ?? a.show.time).localeCompare(b.slot ?? b.show.time),
      );
      if (shows.length > 1 && !/^[a-f\d]{24}$/.test(id))
        throw Error('zig-zag-multiple-shows-without-id');
      const tickets = html
        .find(doc, (node) => helpers.tag(node, 'a'))
        .flatMap((node) => {
          const url = helpers.attr(node, 'href') ?? '';
          if (!/^https:\/\/www\.eventim-light\.com\/de\/a\/[a-f\d]+\/e\/[a-f\d]+\/?$/i.test(url))
            return [];
          return [
            { url, time: clock(/\b(\d{1,2}:[0-5]\d)\s*Uhr\b/i.exec(html.clean(node))?.[1] ?? '') },
          ];
        });
      for (const [index, start] of (shows.length ? shows : [null]).entries()) {
        rows.push({
          title,
          locator,
          show: start?.show ?? { date, time: null },
          doors: start?.doors ?? null,
          rawDateText: date ? new Date(/** @type {number} */ (item.startDate)).toISOString() : null,
          nativeId: /^[a-f\d]{24}$/.test(id) ? (index ? `${id}:show-${index + 1}` : id) : null,
          room: unresolvedRoom ? null : atHall ? hall : atClub ? main : null,
          eventUrl,
          occurrenceUrl: eventUrl === 'about:invalid' ? null : eventUrl,
          noticeText: notice,
          ticketUrls: tickets
            .filter((ticket) => shows.length <= 1 || ticket.time === start?.show.time)
            .map(({ url }) => url),
        });
      }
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
