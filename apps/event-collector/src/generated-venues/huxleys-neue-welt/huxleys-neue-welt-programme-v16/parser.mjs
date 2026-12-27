/** @param {TransitionInput} input @param {TransitionHelpers} helpers @returns {TransitionResult} */
export function transition(input, helpers) {
  const { attr, cls, tag } = helpers;
  const fail = (/** @type {string} */ code) => { throw new Error(code); };
  const { find, one, clean } = helpers.createHtmlReaders({
    hidden: (node) => attr(node, 'hidden') !== undefined || attr(node, 'aria-hidden') === 'true',
    isBlock: (node) => tag(node, 'div'),
    fail,
  });
  const { body, url } = input.response;
  const { source, scope } = input.context;
  if (url !== source.venuePageUrl || !/^text\/html\b/i.test(input.response.contentType ?? '')) {
    fail('huxleys-programme-representation');
  }
  // Require the explicit closing markup: the HTML reader alone can auto-close a truncated list.
  if (!/<\/ul>\s*<\/div>\s*<\/div>\s*<\/p>\s*<\/div>[^<]*<\/div>\s*<\/div>\s*<\/article>\s*<\/main>/i.test(body)) {
    fail('huxleys-programme-end');
  }
  const document = helpers.parseHtml(body);
  const main = one(document, (node) => tag(node, 'main') && attr(node, 'id') === 'main', 'huxleys-main');
  const wrapper = one(main, (node) => attr(node, 'id') === 'em-wrapper', 'huxleys-programme-wrapper');
  const view = one(wrapper, (node) => attr(node, 'data-view') === 'list-grouped', 'huxleys-grouped-view');
  const list = one(view, (node) => cls(node, 'em-events-list-grouped'), 'huxleys-programme-list');

  /** @param {TransitionHtmlNode} node */
  const elements = (node) => (node.children ?? []).filter((child) => child.name !== undefined);
  /** @param {TransitionHtmlNode} node @param {string} name */
  const optionalText = (node, name) => find(node, (n) => cls(n, name)).map(clean).filter(Boolean);

  const groups = elements(list);
  if (!groups.length || groups.length % 2) fail('huxleys-month-groups');
  const links = find(wrapper, (node) => tag(node, 'a') && attr(node, 'href') !== undefined);
  let cardLinks = 0;
  const urls = new Set();
  const room = 'location:huxleys-neue-welt';
  /** @type {RowFact[]} */
  const rows = [];
  let priorMonth = '';
  let cardIndex = 0;
  for (let i = 0; i < groups.length; i += 2) {
    const head = groups[i];
    const cards = groups[i + 1];
    if (!head || !cards || !cls(head, 'month') || !tag(cards, 'ul')) {
      throw new Error('huxleys-month-groups');
    }
    const monthTitle = clean(one(head, (node) => tag(node, 'h3'), 'huxleys-month-heading'));
    const match = /^([A-Za-zä]+) (\d{4})$/.exec(monthTitle);
    const monthName = match?.[1] ?? '';
    const year = match?.[2] ?? '';
    const month = helpers.germanMonthNumber(monthName);
    const monthKey = `${year}-${String(month).padStart(2, '0')}`;
    if (!month || monthKey <= priorMonth || !elements(cards).length) fail('huxleys-month-heading');
    priorMonth = monthKey;
    for (const card of elements(cards)) {
      cardIndex++;
      if (!tag(card, 'li') || !cls(card, 'event-item')) fail('huxleys-event-card');
      const title = clean(one(card, (node) => cls(node, 'eventname'), 'huxleys-event-title'));
      if (!title) fail('huxleys-event-title');
      const dateNode = one(card, (node) => cls(node, 'date'), 'huxleys-event-date');
      const raw = clean(dateNode);
      const dateParts = /^(\d{1,2})\s*([A-Za-zä]+)\.?$/.exec(raw);
      const day = dateParts?.[1] ?? '';
      const dayMonth = dateParts?.[2] ?? '';
      if (!day || (dayMonth !== monthName && helpers.germanMonthNumber(dayMonth, true) !== month)) {
        fail('huxleys-event-date');
      }
      const date = helpers.dateFromParts(day, String(month), year);
      const calendar = new Date(date);
      if (!Number.isFinite(calendar.getTime()) || calendar.toISOString().slice(0, 10) !== date) {
        fail('huxleys-event-date');
      }
      const anchors = find(card, (node) => tag(node, 'a') && attr(node, 'href') !== undefined);
      if (anchors.length > 1) fail('huxleys-event-link');
      cardLinks += anchors.length;
      const href = anchors[0] && attr(anchors[0], 'href');
      let eventUrl = source.venuePageUrl;
      let occurrenceUrl = null;
      if (href) {
        const path = /^(?:https:\/\/huxleysneuewelt\.de)?(\/event\/[a-z\d-]+)\/?$/.exec(href)?.[1];
        if (!path) throw new Error('huxleys-event-link');
        const dated = /^\/event\/(\d{4}-\d{2}-\d{2})-/.exec(path)?.[1];
        if (dated && dated !== date) fail('huxleys-event-url-date-mismatch');
        eventUrl = `https://huxleysneuewelt.de${path}`;
        if (urls.has(eventUrl)) fail('huxleys-duplicate-event-url');
        urls.add(eventUrl);
        occurrenceUrl = eventUrl;
      }
      const timings = optionalText(card, 'time');
      const timing = timings.length === 1 ? timings[0] ?? '' : '';
      const start = /(?:^|\|\s*)Beginn:\s*((?:[01]\d|2[0-3]):[0-5]\d)(?=\s*(?:\||$))/.exec(timing);
      const doors = /(?:^|\|\s*)Einlass:\s*((?:[01]\d|2[0-3]):[0-5]\d)(?=\s*(?:\||$))/.exec(timing);
      const notice = [...optionalText(card, 'anderungen'), ...optionalText(card, 'canceledsoldout')].join(' / ');
      if (scope.kind === 'date-bounded' && ((scope.from && date < scope.from) || (scope.to && date > scope.to))) continue;
      rows.push({
        title,
        locator: `programme-card:${cardIndex}`,
        rawDateText: `${raw} (${monthTitle})`,
        show: { date, time: start?.[1] ?? null, rawTimeText: start?.[0] ?? null },
        doors: doors?.[1] ? { date, time: doors[1], rawTimeText: doors[0].replace(/^\|\s*/, '') } : null,
        room,
        noticeText: notice || null,
        eventUrl,
        occurrenceUrl,
      });
    }
  }
  // Links outside confirmed cards may be a new paging control. Don't accept a partial graph.
  if (links.length !== cardLinks) fail('huxleys-unrecognised-programme-link');
  return { state: null, page: {
    rows, links: [], termination: rows.length ? 'source-end' : 'explicit-empty',
    emptyEvidence: !rows.length, hydrationMatched: true, scopeProven: true,
    locationIds: [room], evidenceLocator: 'closed-grouped-programme',
  } };
}
