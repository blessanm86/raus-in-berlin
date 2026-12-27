/** @param {TransitionInput} input @param {TransitionHelpers} helpers @returns {TransitionResult} */
export function transition(input, helpers) {
  const { attr, tag, cls, parseHtml, dateFromParts, germanMonthNumber } = helpers;
  const { find, clean } = helpers.createHtmlReaders({
    hidden: (node) => tag(node, 'var') || attr(node, 'hidden') !== undefined || cls(node, 'hidden'),
    isBlock: (node) => tag(node, 'p') || tag(node, 'div'),
  });
  const document = parseHtml(input.response.body);
  const [calendar, extra] = find(document, (node) => attr(node, 'id') === 'view-calendar-page-1');
  if (
    !/^text\/html(?:;|$)/i.test(input.response.contentType ?? '') ||
    !calendar || extra ||
    find(calendar, (node) => attr(node, 'id') === 'views-exposed-form-calendar-page-1').length !== 1 ||
    find(calendar, (node) => attr(node, 'rel') === 'next' || cls(node, 'pager') || cls(node, 'js-pager__items')).length
  ) throw Error('holzmarkt-calendar-layout');

  const today = new Date(input.context.referenceTime).toLocaleDateString('en-CA', { timeZone: 'Europe/Berlin' });
  const currentMonth = today.slice(0, 7).replace('-', '');
  const { scope } = input.context;
  const [months, extraMonths] = find(calendar, (node) => attr(node, 'id') === 'view-calendar-page-1-months');
  const advertised = months ? find(months, (node) => attr(node, 'data-target-month') !== undefined)
    .map((node) => attr(node, 'data-target-month') ?? '') : [];
  const wrappers = find(calendar, (node) => cls(node, 'views-row'));
  const markers = find(calendar, (node) => cls(node, 'month-indicator'));
  const rendered = markers.map(clean);
  const emptyMessage = find(calendar, (node) => tag(node, 'em') && clean(node) === 'Es gibt leider keine bevorstehenden Veranstaltungen.').length === 1;
  if (wrappers.length ? (
    !months || extraMonths || !rendered.length || emptyMessage ||
    [...rendered, ...advertised].some((month) => !/^\d{4}(?:0[1-9]|1[0-2])$/.test(month)) ||
    rendered.some((month) => !advertised.includes(month)) ||
    advertised.some((month) => month >= currentMonth && !rendered.includes(month)) ||
    find(calendar, (node) => tag(node, 'article') && cls(node, 'node-event')).length !== wrappers.length
  ) : !emptyMessage) throw Error('holzmarkt-calendar-month-closure');

  /** @type {RowFact[]} */
  const rows = [];
  let month = '';
  for (const [index, wrapper] of wrappers.entries()) {
    const [marker] = find(wrapper, (node) => cls(node, 'month-indicator'));
    if (marker) month = clean(marker);
    const [card, extraCard] = find(wrapper, (node) => tag(node, 'article') && cls(node, 'node-event') && cls(node, 'view-mode-teaser'));
    if (!month || !card || extraCard) throw Error('holzmarkt-calendar-card-layout');
    const text = /** @param {string} className */ (className) => {
      const [node] = find(card, (element) => cls(element, className));
      return node ? clean(node) : '';
    };
    const room = text('location');
    const widgetRooms = [...new Set(helpers.findNodes(card, (node) => tag(node, 'var') && cls(node, 'atc_location')).map((node) => helpers.cleanText(helpers.rawNodeText(node)).toLowerCase()).filter(Boolean))];
    // The unfiltered Holzmarkt view is shared; a missing room alone cannot establish Säälchen membership.
    if (room ? room.toLowerCase() !== 'säälchen' : widgetRooms.length !== 1 || widgetRooms[0] !== 'säälchen') continue;
    const [heading, extraHeading] = find(card, (node) => tag(node, 'h2'));
    const [bookmark, extraBookmark] = heading ? find(heading, (node) => tag(node, 'a') && attr(node, 'rel') === 'bookmark') : [];
    const title = bookmark && clean(bookmark);
    const path = bookmark && attr(bookmark, 'href');
    const locator = `calendar-card:${index + 1}`;
    if (!title || extraHeading || extraBookmark) throw Error('holzmarkt-card-title:' + locator);
    if (!path || !/^\/veranstaltung\/[a-z0-9][a-z0-9_-]*$/i.test(path)) throw Error('holzmarkt-card-event-url:' + locator);
    const tickets = find(card, (node) => cls(node, 'link-ticket'))
      .map((node) => attr(node, 'href')?.trim() ?? '')
      .filter((href) => /^https?:\/\/[a-z0-9.-]+(?::\d+)?(?:[/?#][^\s]*)?$/i.test(href));

    const day = /^(\d{1,2})\.$/.exec(text('cal--day'))?.[1];
    const monthNumber = germanMonthNumber(text('cal--month').slice(0, 3), true);
    const headerDate = day && monthNumber === Number(month.slice(4))
      ? dateFromParts(day, month.slice(4), month.slice(0, 4)) : null;
    const labelled = text('body-content');
    const rawDate = /^Datum:\s*(\d{1,2}\.\d{1,2}\.(?:\d{4}|\d{2}))\b/i.exec(labelled)?.[1];
    const parts = rawDate?.split('.');
    const declared = parts?.[0] && parts[1] && parts[2]
      ? dateFromParts(parts[0], parts[1], parts[2].length === 2 ? `20${parts[2]}` : parts[2]) : null;
    // Eventim product 21196717 corroborates the labelled date on the official event page.
    // Do not generalize this witnessed one-year CMS mismatch to other performances.
    const canOzanYear = path === '/veranstaltung/can-ozan' && headerDate === '2027-12-27' && declared === '2026-12-27' &&
      tickets.includes('https://www.eventim.de/event/can-ozan-saeaelchen-21196717/');
    if (!headerDate || (declared && declared !== headerDate && !canOzanYear)) throw Error('holzmarkt-card-date:' + locator);
    const date = declared ?? headerDate;
    const instant = new Date(date);
    if (!Number.isFinite(instant.getTime()) || instant.toISOString().slice(0, 10) !== date) throw Error('holzmarkt-card-date:' + locator);
    const from = scope.kind === 'date-bounded' ? scope.from : today;
    if ((from && date < from) || (scope.kind === 'date-bounded' && scope.to && date > scope.to)) continue;

    /** @param {string | undefined} value */
    const clock = (value) => /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value ?? '') ? (value ?? null) : null;
    const show = clock(/(?:^|\s)Beginn:\s*(\d{2}:\d{2})\b/i.exec(labelled)?.[1]);
    const displayed = /^(\d{2}:\d{2})\s*Uhr$/.exec(text('doors'))?.[1];
    const doors = clock(/(?:^|\s)Einlass:\s*(\d{2}:\d{2})\b/i.exec(labelled)?.[1] ?? displayed);
    const end = clock(/(?:^|\s)Ende:\s*(\d{2}:\d{2})\b/i.exec(labelled)?.[1]);
    rows.push({
      title, locator, rawDateText: rawDate ?? `${text('cal--day')} ${text('cal--month')} ${month.slice(0, 4)}`,
      show: { date, time: show, rawTimeText: show },
      doors: doors ? { date, time: doors, rawTimeText: doors } : null,
      end: show && end && end >= show ? { date, time: end, rawTimeText: end } : null,
      room: 'location:saalchen', eventUrl: path, nativeId: `${path}|${date}`, ticketUrls: tickets,
    });
  }
  return {
    state: null,
    page: {
      rows, links: [], termination: rows.length ? 'source-end' : 'explicit-empty',
      emptyEvidence: rows.length === 0, hydrationMatched: true, scopeProven: true,
      locationIds: ['location:saalchen'], evidenceLocator: 'view-calendar-page-1',
    },
  };
}
