const origin = 'https://www.max-schmeling-halle.de';
const hall = 'Max-Schmeling-Halle';
const room = 'location:max-schmeling-halle';
const detailReason = 'relocated-performance';
const programmeLocator = 'main.event-list .eventList + advertised month filters';

/** @typedef {{url:string, title:string, locator:string, key:string, show:RowClock, rawDateText:string, badge:string, type:string, programmeUrl:string}} Move */

/** @param {string} value */
function pathOf(value) {
  const path = value.replace(/^https:\/\/(?:www\.)?max-schmeling-halle\.de(?=\/)/, '');
  return /^\/events\/event\/(?:[\w-]+\/)*[\w-]+\/?$/.test(path) ? path.replace(/\/$/, '') : null;
}

/** @param {TransitionInput} input @param {TransitionHelpers} h @returns {TransitionResult} */
export function transition({ state, context, response }, h) {
  const { attr, cls, tag, findNodes } = h;
  const doc = h.parseHtml(response.body);
  const { find, one, clean } = h.createHtmlReaders({
    hidden: (n) =>
      ['script', 'style', 'template', 'noscript'].includes(n.name ?? '') ||
      attr(n, 'hidden') !== undefined ||
      attr(n, 'aria-hidden') === 'true',
    isBlock: (n) => /^(?:p|div|section|br)$/.test(n.name ?? ''),
  });
  /** @param {TransitionHtmlNode} root @param {string} name */
  const text = (root, name) => {
    const matches = find(root, (n) => cls(n, name));
    return matches.length === 1 && matches[0] ? clean(matches[0]) : '';
  };
  /** @type {TransitionPage} */
  const page = {
    rows: [],
    links: [],
    termination: null,
    emptyEvidence: false,
    hydrationMatched: true,
    scopeProven: true,
    locationIds: [room],
    evidenceLocator: programmeLocator,
  };

  if (context.kind === 'detail') {
    const moves = /** @type {Move[]} */ (state);
    const path = pathOf(response.url);
    const selected = moves.filter((move) => path && move.url === origin + path);
    if (!selected.length) throw Error('unexpected-relocation-detail');
    const header = one(doc, (n) => cls(n, 'eventHeader'), 'missing-event-header');
    const title = clean(one(header, (n) => tag(n, 'h1'), 'missing-detail-title'));
    const noticeBlock = one(doc, (n) => cls(n, 'event-content'), 'missing-event-content');
    const notices = find(
      noticeBlock,
      (n) => tag(n, 'p') && cls(n, 'quote') && cls(n, 'highlight'),
    ).map(clean);
    const performances = find(doc, (n) => cls(n, 'performanceItem'));
    page.evidenceLocator = '.eventHeader + .eventPerformances + .event-content';
    for (const move of selected) {
      const slots = performances.filter(
        (n) =>
          find(
            n,
            (slot) =>
              tag(slot, 'time') &&
              attr(slot, 'itemprop') === 'startDate' &&
              (attr(slot, 'datetime') ?? '').slice(0, 16) === `${move.show.date} ${move.show.time}`,
          ).length === 1,
      );
      const slot = slots.length === 1 ? slots[0] : undefined;
      // A production-wide note cannot be applied to a different performance behind the same URL.
      const destination =
        /^Achtung, die Show wurde aus der Max-Schmeling-Halle (?:in die|in den|ins|in das) (.+?) verlegt\.?$/i;
      const transfers = notices.filter((note) => destination.test(note));
      const notice =
        slot &&
        title === move.title &&
        transfers.length === 1 &&
        find(slot, (n) => cls(n, 'performance') && cls(n, 'transfered')).length === 1
          ? transfers[0]
          : undefined;
      if (!notice || destination.exec(notice)?.[1]?.toLowerCase() === hall.toLowerCase()) {
        // The advertised clock is not a proven performance date at a resolved destination.
        page.rows.push({
          title: move.title,
          locator: move.locator,
          occurrenceKey: move.key,
          kind: 'performance',
          show: null,
          noticeText: move.badge,
        });
        continue;
      }
      page.rows.push({
        title: move.title,
        locator: `.eventPerformances startDate ${move.show.date} ${move.show.time} + .event-content .quote.highlight`,
        kind: 'notice',
        occurrenceKey: `${move.key}:relocation`,
        eventUrl: move.url,
        detailUrl: move.url,
        corroboratingUrls: [move.programmeUrl],
        sourceLabels: [
          { field: 'event-type', value: move.type },
          { field: 'ticket-status', value: move.badge },
        ].filter((n) => n.value),
        notices: [
          {
            kind: 'relocation',
            text: notice,
            priorLocationIds: [room],
            priorSchedule: { show: move.show, rawDateText: move.rawDateText },
            evidenceUrls: [response.url],
          },
        ],
      });
    }
    return { state: moves.filter((move) => !selected.includes(move)), page };
  }

  const main = one(doc, (n) => tag(n, 'main') && cls(n, 'event-list'), 'missing-programme-main');
  const inventory = one(main, (n) => cls(n, 'eventList'), 'missing-programme-list');
  if (
    findNodes(doc, (n) => (attr(n, 'rel') ?? '').split(/\s+/).includes('next')).length ||
    find(
      inventory,
      (n) =>
        attr(n, 'data-next') !== undefined ||
        /\b(?:pagination|load-more|next-page)\b/i.test(attr(n, 'class') ?? ''),
    ).length
  )
    throw Error('unproved-programme-continuation');
  const filters = one(
    main,
    (n) => tag(n, 'form') && cls(n, 'filterForm'),
    'missing-programme-filter',
  );
  const checked = find(filters, (n) => tag(n, 'input') && attr(n, 'checked') !== undefined);
  if (
    checked.length !== 1 ||
    !checked[0] ||
    attr(checked[0], 'id') !== 'location-5728' ||
    find(
      filters,
      (n) => tag(n, 'input') && attr(n, 'type') === 'search' && Boolean(attr(n, 'value')),
    ).length
  )
    throw Error('unexpected-programme-filter');
  const months = new Set(
    find(
      filters,
      (n) =>
        tag(n, 'button') && attr(n, 'name') === 'tx_t3events_eventlist[overwriteDemand][month]',
    ).map((n) => attr(n, 'value')),
  );
  const covered = new Set();
  const cards = find(
    inventory,
    (n) => tag(n, 'a') && (cls(n, 'ticketWrap') || attr(n, 'data-headline') !== undefined),
  );
  if (!cards.length || !months.size) throw Error('unproven-empty-programme');
  /** @type {Move[]} */
  const moves = [];
  let selected = 0;
  let inScope = 0;
  for (const [i, card] of cards.entries()) {
    const cohort = `${attr(card, 'data-year')}-${attr(card, 'data-month')}`;
    covered.add(cohort);
    if (['Velodrom', 'UFO'].includes(text(card, 'location'))) continue;
    selected++;
    const locator = `.eventList a.ticketWrap card ${i + 1}`;
    const title = text(card, 'title');
    const rawDateText = text(card, 'date-output');
    const day = text(card, 'day').match(/^(\d{1,2})\.$/)?.[1] ?? '';
    const year = attr(card, 'data-year') ?? '';
    const month = h.germanMonthNumber(text(card, 'month'));
    const date = h.dateFromParts(day, String(month), year);
    const parsedDate = new Date(date);
    const validDate =
      /^20\d{2}-\d{2}-\d{2}$/.test(date) &&
      Number.isFinite(parsedDate.valueOf()) &&
      parsedDate.toISOString().slice(0, 10) === date &&
      date.slice(0, 7) === cohort &&
      text(card, 'year') === `'${year.slice(2)}` &&
      text(card, 'weekday') ===
        ['So.,', 'Mo.,', 'Di.,', 'Mi.,', 'Do.,', 'Fr.,', 'Sa.,'][parsedDate.getUTCDay()];
    const { scope } = context;
    if (
      validDate &&
      scope.kind === 'date-bounded' &&
      ((scope.from && date < scope.from) || (scope.to && date > scope.to))
    )
      continue;
    inScope++;
    const path = pathOf(attr(card, 'href') ?? '');
    const rawTimeText = text(card, 'begin');
    const time = rawTimeText.match(/^((?:[01]\d|2[0-3]):[0-5]\d) Uhr$/)?.[1] ?? null;
    const key = `${path}|${date}|${time ?? ''}`;
    const badge = text(card, 'ticketSignal');
    const type = attr(card, 'data-type') ?? '';
    const url = path ? origin + path : '';
    const isHall = cls(card, 'msh') && text(card, 'location') === hall;
    const show = { date, time, ...(rawTimeText && { rawTimeText }) };
    const relocated =
      /\bverlegt\b/i.test(badge) ||
      find(card, (n) => cls(n, 'ticketSignal') && cls(n, 'transfered')).length > 0;
    if (relocated && isHall && title && validDate && time && path) {
      moves.push({
        url,
        title,
        locator,
        key,
        show,
        rawDateText,
        badge,
        type,
        programmeUrl: response.url,
      });
      continue;
    }
    page.rows.push({
      title,
      locator,
      kind: 'performance',
      eventUrl: path ? url : attr(card, 'href') ? 'about:invalid' : null,
      detailUrl: url || null,
      ...(path && { occurrenceKey: key }),
      show: isHall && validDate && !relocated ? show : null,
      rawDateText,
      room,
      sourceLabels: [
        { field: 'event-type', value: type },
        { field: 'ticket-status', value: badge },
      ].filter((n) => n.value),
      ...(badge === 'Im Vorverkauf erhältlich'
        ? { availability: 'available' }
        : badge === 'ausverkauft'
          ? { availability: 'sold_out' }
          : badge
            ? { noticeText: badge }
            : {}),
    });
  }
  if (!selected || covered.size !== months.size || [...covered].some((month) => !months.has(month)))
    throw Error('unproved-programme-inventory');
  page.termination = inScope ? 'source-end' : 'explicit-empty';
  page.emptyEvidence = inScope === 0;
  page.links = [...new Set(moves.map((move) => move.url))].map((url) => ({
    url,
    kind: 'detail',
    representation: 'html',
    reason: detailReason,
  }));
  return { state: moves, page };
}
