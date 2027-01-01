const origin = 'https://ufafabrik.de';
const weekday = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const rooms = {
  Theatersaal: 'location:ufafabrik-theatersaal',
  'Varieté Salon': 'location:ufafabrik-variete-salon',
  'Wolfgang Neuss Salon': 'location:ufafabrik-wolfgang-neuss-salon',
  'Überdachte Freiluftbühne': 'location:ufafabrik-freiluftbuehne',
};

/** @param {TransitionInput} input @param {TransitionHelpers} helpers @returns {TransitionResult} */
export function transition(
  { state, context: { source, scope, referenceTime }, response },
  helpers,
) {
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Berlin',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(referenceTime));
  const from =
    scope.kind === 'date-bounded' && scope.from && scope.from > today ? scope.from : today;
  const to = scope.kind === 'date-bounded' ? scope.to : null;
  const prior = /** @type {{pending: string[], emitted: number} | null} */ (state);
  const month = prior?.pending[0] ?? today.slice(0, 7).replace('-', '');
  const period = `${month.slice(0, 4)}-${month.slice(4)}`;
  const expectedUrl = prior ? `${origin}/program/${month}` : source.venuePageUrl;
  if (response.url !== expectedUrl || !/^text\/html(?:;|$)/i.test(response.contentType ?? ''))
    throw Error('ufafabrik-unexpected-calendar-response');

  const { attr, cls, tag, parseHtml, createHtmlReaders } = helpers;
  const { find, one, clean } = createHtmlReaders({
    hidden: (node) => tag(node, 'script') || tag(node, 'style'),
    isBlock: (node) => tag(node, 'div'),
  });
  /** @param {TransitionHtmlNode} node @param {string} name */
  const byClass = (node, name) => find(node, (child) => cls(child, name));
  /** @param {TransitionHtmlNode} node @param {string} name */
  const field = (node, name) => byClass(node, `views-field-${name}`)[0];
  /** @param {TransitionHtmlNode | undefined} node */
  const text = (node) => (node ? clean(node) : '');
  const doc = parseHtml(response.body);
  const table = one(
    doc,
    (node) =>
      tag(node, 'table') &&
      attr(node, 'data-calendar-view') === 'calendar_events' &&
      attr(node, 'data-calendar-view-view-id') === 'program',
    'ufafabrik-missing-calendar',
  );
  const gridYear = attr(table, 'data-calendar-view-year') ?? '';
  const gridMonth = attr(table, 'data-calendar-view-month') ?? '';
  const staleEntry =
    !prior &&
    /^\d{4}$/.test(gridYear) &&
    /^(?:0[1-9]|1[0-2])$/.test(gridMonth) &&
    gridYear + gridMonth < month;
  if ((gridYear !== month.slice(0, 4) || gridMonth !== month.slice(4)) && !staleEntry)
    throw Error('ufafabrik-wrong-calendar-month');

  const nav = one(
    doc,
    (node) => attr(node, 'id') === 'block-ufafabrik-programlinksblock',
    'ufafabrik-missing-month-index',
  );
  const advertised = find(nav, (node) => tag(node, 'a')).map(
    (node) => /^\/program\/(\d{4}(?:0[1-9]|1[0-2]))$/.exec(attr(node, 'href') ?? '')?.[1] ?? '',
  );
  if (
    !advertised.includes(month) ||
    advertised.some((value) => !value) ||
    new Set(advertised).size !== advertised.length
  )
    throw Error('ufafabrik-invalid-month-index');
  const remaining = advertised.filter((link) => link > month).sort();
  const cursor = new Date(`${period}-01T00:00:00Z`);
  for (const value of remaining) {
    cursor.setUTCMonth(cursor.getUTCMonth() + 1);
    if (value !== cursor.toISOString().slice(0, 7).replace('-', ''))
      throw Error('ufafabrik-month-index-gap');
  }
  const visible = remaining.filter((link) => !to || link <= to.slice(0, 7).replace('-', ''));
  const queued = prior?.pending.slice(1) ?? [];
  // Both lists are contiguous from the current month. Menus on different pages
  // can extend the horizon, but a shorter one cannot remove a month already queued.
  const pending = visible.length > queued.length ? visible : queued;

  // The undated entry can still serve the previous month at rollover. Only its
  // official index is useful then; every dated response must prove its own grid.
  if (staleEntry)
    return {
      state: { pending: [month, ...pending], emitted: 0 },
      page: {
        rows: [],
        links: [
          { url: `${origin}/program/${month}`, kind: 'month', representation: 'html', reason: null },
        ],
        termination: null,
        emptyEvidence: false,
        hydrationMatched: true,
        scopeProven: true,
        locationIds: [],
        evidenceLocator: 'calendar:month-index',
      },
    };

  const days = find(table, (node) => tag(node, 'td') && cls(node, 'current-month'));
  const daysInMonth = new Date(
    Date.UTC(Number(month.slice(0, 4)), Number(month.slice(4)), 0),
  ).getUTCDate();
  if (days.length !== daysInMonth) throw Error('ufafabrik-incomplete-calendar');
  /** @type {RowFact[]} */
  const rows = [];
  for (const [index, cell] of days.entries()) {
    const day = String(index + 1).padStart(2, '0');
    const date = `${period}-${day}`;
    if (
      attr(cell, 'data-calendar-view-day') !== day ||
      attr(cell, 'data-calendar-view-month') !== month.slice(4) ||
      attr(cell, 'data-calendar-view-year') !== month.slice(2, 4)
    )
      throw Error('ufafabrik-incomplete-calendar');
    const cards = byClass(cell, 'calendar-view-day__row');
    if (!cards.length && attr(cell, 'data-calendar-view-results') === '0' && cls(cell, 'empty'))
      continue;
    const heading = one(
      cell,
      (node) => tag(node, 'time') && cls(node, 'calendar-view-day__number'),
      'ufafabrik-missing-day-heading',
    );
    // The separate data-calendar-view-results attribute undercounts some populated days.
    const count = /^(\d+) (?:results?|Ergebnisse?)\b/.exec(attr(heading, 'title') ?? '')?.[1];
    if (!cards.length || Number(count) !== cards.length)
      throw Error('ufafabrik-incomplete-day-inventory');
    if (date < from || (to && date > to)) continue;
    const rawDate = attr(heading, 'datetime') ?? '';
    const expectedWeekday = weekday[new Date(date).getUTCDay()];
    const validDate =
      /^(\d{4}-\d{2}-\d{2})CE(?:S)?T00:00:00$/.exec(rawDate)?.[1] === date &&
      expectedWeekday !== undefined &&
      cls(cell, expectedWeekday);
    for (const [position, card] of cards.entries()) {
      const titleNode = field(card, 'title');
      const title = text(titleNode);
      const detail = field(card, 'view-node');
      const link =
        (titleNode && find(titleNode, (node) => tag(node, 'a'))[0]) ??
        (detail && find(detail, (node) => tag(node, 'a'))[0]);
      const href = link && attr(link, 'href');
      const path = href?.startsWith(origin + '/') ? href.slice(origin.length) : href;
      const id = /^\/veranstaltung\/(\d+)\/[^/?#\s]+$/.exec(path ?? '')?.[1];
      const eventUrl = id && path ? origin + path : link ? 'about:invalid' : null;
      const roomName = text(field(card, 'field-venue'));
      const room = Object.entries(rooms).find(([name]) => name === roomName)?.[1] ?? null;
      const time = text(field(card, 'field-time')) || null;
      const banners = byClass(card, 'event-banner');
      const notice = banners.find((node) => !cls(node, 'buy-tickets'));
      const change = [title, text(field(card, 'field-subtitle'))].find((value) =>
        /^(?:abgesagt|verschoben|verlegt)\b/i.test(value),
      );
      rows.push({
        title,
        locator: `calendar:${date}:card-${position + 1}`,
        rawDateText: rawDate || null,
        show: { date: validDate ? date : '', time, rawTimeText: time },
        room,
        nativeId: id ? `${id}:${date}:${time ?? 'date-only'}` : null,
        eventUrl,
        detailUrl: id ? eventUrl : null,
        noticeText: change ?? (text(notice) || null),
        ticketUrls: banners
          .filter((node) => cls(node, 'buy-tickets'))
          .flatMap((banner) =>
            find(banner, (node) => tag(node, 'a')).map((node) => attr(node, 'href') ?? ''),
          )
          .filter((url) => /^\/node\/\d+\/booking$/.test(url)),
      });
    }
  }
  if (
    byClass(table, 'calendar-view-day__row').length !==
    days.reduce((n, cell) => n + byClass(cell, 'calendar-view-day__row').length, 0)
  )
    throw Error('ufafabrik-unaccounted-calendar-card');

  const next = pending[0];
  const emitted = (prior?.emitted ?? 0) + rows.length;
  const emptyEvidence = !next && emitted === 0;
  return {
    state: next ? { pending, emitted } : null,
    page: {
      rows,
      links: next
        ? [
            {
              url: `${origin}/program/${next}`,
              kind: 'month',
              representation: 'html',
              reason: null,
            },
          ]
        : [],
      termination: next ? null : emptyEvidence ? 'explicit-empty' : 'source-end',
      emptyEvidence,
      hydrationMatched: true,
      scopeProven: true,
      locationIds: [...source.servedLocationIds],
      evidenceLocator: `calendar:${period}`,
    },
  };
}
