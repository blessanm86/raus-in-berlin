const rooms = { Velodrom: 'location:velodrom', UFO: 'location:velodrom-ufo' };
const weekdays = ['So.,', 'Mo.,', 'Di.,', 'Mi.,', 'Do.,', 'Fr.,', 'Sa.,'];

/** @param {TransitionInput} input @param {TransitionHelpers} helpers @returns {TransitionResult} */
export function transition({ context, response, state }, helpers) {
  const { attr, cls, tag, parseHtml, dateFromParts, germanMonthNumber } = helpers;
  const { clean, find } = helpers.createHtmlReaders({
    hidden: (node) => attr(node, 'hidden') !== undefined,
    isBlock: (node) => tag(node, 'div') || tag(node, 'p'),
  });
  if (!/^text\/html(?:;|$)/i.test(response.contentType ?? '')) throw Error('velodrom-html-required');
  const document = parseHtml(response.body);
  /** @param {TransitionHtmlNode} parent @param {string} name */
  const text = (parent, name) => {
    const [node] = find(parent, (el) => cls(el, name), true);
    return node ? clean(node).replace(/\u00ad/g, '') : '';
  };
  /** @param {TransitionHtmlNode} parent */
  const date = (parent) => {
    const day = /^(\d{1,2})\.$/.exec(text(parent, 'day'))?.[1];
    const month = germanMonthNumber(text(parent, 'month'));
    const year = /^'(\d{2})$/.exec(text(parent, 'year'))?.[1];
    if (!day || !month || !year) return '';
    const value = dateFromParts(day, String(month), `20${year}`);
    const civil = new Date(value);
    return Number.isFinite(civil.getTime()) && civil.toISOString().slice(0, 10) === value &&
      weekdays[civil.getUTCDay()] === text(parent, 'weekday') ? value : '';
  };
  /** @param {string} value */
  const time = (value) => /^(\d{2}:\d{2})\s*Uhr$/.exec(value)?.[1] ?? null;
  /** @type {RowFact[]} */
  const rows = [];
  /** @type {TransitionPage} */
  const page = {
    rows, links: [], termination: null, emptyEvidence: false, hydrationMatched: true,
    scopeProven: true, locationIds: [...context.source.servedLocationIds], evidenceLocator: '.eventList',
  };

  if (context.kind === 'detail') {
    const pending = Array.isArray(state) ? state.find((entry) => Array.isArray(entry) && entry[0] === response.url) : null;
    if (!Array.isArray(pending)) throw Error('velodrom-detail-url');
    const [, title, day, start, rawDate, badge, type, priorRoom] = pending;
    if (typeof title !== 'string' || typeof day !== 'string' || typeof start !== 'string' ||
      typeof rawDate !== 'string' || typeof badge !== 'string' || typeof type !== 'string' ||
      typeof priorRoom !== 'string') throw Error('velodrom-detail-state');
    const [event, extra] = find(document, (el) => cls(el, 'eventSingle'));
    const [heading] = event ? find(event, (el) => tag(el, 'h1') && attr(el, 'itemprop') === 'name') : [];
    const matches = event ? find(event, (el) => cls(el, 'performance')).filter((el) =>
      date(el) === day && time(text(el, 'begin')) === (start || null)) : [];
    if (!event || extra || heading === undefined || clean(heading).replace(/\u00ad/g, '') !== title || matches.length !== 1)
      throw Error('velodrom-detail-slot');
    const notices = find(event, (el) => tag(el, 'p') && cls(el, 'highlight')).map(clean);
    const confirmed = notices.flatMap((text) => {
      const destination = /\b(?:ins|in die|in das|in den) ([^.!?]{1,100}) verlegt[.!?]/i.exec(text)?.[1];
      return destination ? [{ text, destination }] : [];
    });
    const [notice] = confirmed.length === 1 ? confirmed : [];
    const room = notice?.destination === 'Velodrom' ? rooms.Velodrom :
      notice?.destination === 'UFO' || notice?.destination === 'UFO im Velodrom' ? rooms.UFO : null;
    const listingUrl = context.source.entryUrls[0];
    if (!listingUrl) throw Error('velodrom-detail-listing');
    page.evidenceLocator = '.eventSingle .event-content';
    rows.push({
      title, locator: '.eventSingle .event-content', occurrenceUrl: response.url, rawDateText: rawDate,
      show: { date: notice ? day : '', time: start || null },
      room, kind: notice && !room ? 'notice' : 'performance', corroboratingUrls: [listingUrl],
      sourceLabels: [{ field: 'event-type', value: type }, { field: 'ticket-status', value: badge }],
      ...(notice ? {
        notices: [{ kind: 'relocation', text: notice.text, priorLocationIds: [priorRoom] }],
      } : { noticeText: badge }),
    });
    return { state, page };
  }

  const [inventory, extra] = find(document, (el) => cls(el, 'eventList'));
  const [monthMenu, extraMenu] = find(document, (el) => cls(el, 'performance-months'));
  if (!inventory || extra || !monthMenu || extraMenu ||
    find(document, (el) => attr(el, 'rel')?.split(/\s+/).includes('next') === true ||
      cls(el, 'pagination') || cls(el, 'pager') || cls(el, 'load-more') ||
      attr(el, 'data-next-page') !== undefined, true).length ||
    Object.keys(response.safePaginationHeaders ?? {}).length)
    throw Error('velodrom-programme-layout');
  const months = find(monthMenu, (el) => tag(el, 'button'), true).map((el) => {
    if (cls(el, 'active')) throw Error('velodrom-programme-filtered');
    return attr(el, 'value') ?? '';
  });
  const cards = find(inventory, (el) => cls(el, 'ticketWrap'), true);
  const groups = find(inventory, (el) => cls(el, 'eventMonths'), true).map((el) => {
    const [month, year] = clean(el).split(' ');
    return `${year}-${String(germanMonthNumber(month ?? '')).padStart(2, '0')}`;
  });
  const rendered = new Set(cards.map((el) => `${attr(el, 'data-year')}-${attr(el, 'data-month')}`));
  if (!cards.length || !months.length || new Set(months).size !== months.length ||
    new Set(groups).size !== groups.length || groups.length !== months.length || rendered.size !== months.length ||
    months.some((month) => !/^\d{4}-(?:0[1-9]|1[0-2])$/.test(month) || !groups.includes(month) || !rendered.has(month)) ||
    find(inventory, (el) => cls(el, 'event-title'), true).length !== cards.length)
    throw Error('velodrom-programme-month-closure');

  /** @type {string[][]} */
  const pending = [];
  const urls = new Set();
  const { scope } = context;
  const today = new Date(context.referenceTime).toLocaleDateString('en-CA', { timeZone: 'Europe/Berlin' });
  for (const [index, card] of cards.entries()) {
    const location = text(card, 'location');
    if (location === 'Max-Schmeling-Halle') continue;
    const room = location === 'Velodrom' ? rooms.Velodrom : location === 'UFO' ? rooms.UFO : null;
    if (!room) throw Error('velodrom-programme-unknown-venue');
    const title = text(card, 'title');
    const day = date(card);
    const start = time(text(card, 'begin'));
    if (day && (day < today || (scope.kind === 'date-bounded' &&
      ((scope.from && day < scope.from) || (scope.to && day > scope.to))))) continue;
    const href = attr(card, 'href') ?? '';
    const path = /^(?:https:\/\/(?:www\.)?(velodrom\.de|ufo-velodrom\.de))?(\/events\/event\/[\w%/-]+)$/i.exec(href);
    const eventUrl = path?.[2] ? `https://www.${path[1] ?? 'velodrom.de'}${path[2]}` : 'about:invalid';
    if (path && urls.has(eventUrl)) throw Error('velodrom-programme-shared-slot-url');
    if (path) urls.add(eventUrl);
    const rawDateText = text(card, 'date-output');
    const badge = text(card, 'ticketSignal');
    const type = attr(card, 'data-type') ?? '';
    const locator = `.eventList .ticketWrap[${index + 1}]`;
    const availability = badge === 'Im Vorverkauf erhältlich' ? 'available' : badge === 'ausverkauft' ? 'sold_out' : null;
    const moved = /^verlegt\b/i.test(badge) || find(card, (el) => cls(el, 'transfered')).length > 0;
    if (moved && path && title && day) {
      pending.push([eventUrl, title, day, start ?? '', rawDateText, badge, type, room]);
      page.links.push({ url: eventUrl, kind: 'detail', representation: 'html', reason: 'move-destination' });
      continue;
    }
    rows.push({
      title, locator, eventUrl, ...(path && { occurrenceUrl: eventUrl }), rawDateText,
      show: { date: moved ? '' : day, time: start }, room, availability,
      sourceLabels: [
        ...(type ? [{ field: 'event-type', value: type }] : []),
        ...(badge ? [{ field: 'ticket-status', value: badge }] : []),
      ],
      noticeText: availability ? null : badge || null,
    });
  }
  page.emptyEvidence = rows.length === 0 && pending.length === 0;
  page.termination = page.emptyEvidence ? 'explicit-empty' : 'source-end';
  return { state: pending, page };
}
