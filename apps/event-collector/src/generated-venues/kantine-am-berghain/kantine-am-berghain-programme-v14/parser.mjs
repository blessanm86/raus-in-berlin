/** @param {TransitionInput} input @param {TransitionHelpers} helpers @returns {TransitionResult} */
export function transition(input, helpers) {
  const { attr, cls, tag } = helpers;
  const { body, url, contentType, safePaginationHeaders } = input.response;
  const { source, scope } = input.context;
  const roomName = 'Kantine am Berghain';
  const location = 'location:kantine-am-berghain';
  if (url !== source.venuePageUrl || !/^text\/html\b/i.test(contentType ?? '')) {
    throw Error('kantine-programme-representation');
  }
  // A tolerant DOM can auto-close truncated HTML; require the actual programme and document tail.
  if (!/<\/main>\s*<\/div>\s*<\/div>[\s\S]*<\/body>\s*<\/html>\s*$/i.test(body)) {
    throw Error('kantine-programme-tail');
  }
  const { find, one, clean } = helpers.createHtmlReaders({
    hidden: (node) => attr(node, 'hidden') !== undefined || attr(node, 'aria-hidden') === 'true',
    isBlock: (node) => tag(node, 'div'),
  });
  const document = helpers.parseHtml(body);
  if (
    safePaginationHeaders?.link ||
    find(
      document,
      (node) =>
        /^next$/i.test(attr(node, 'rel') ?? '') ||
        attr(node, 'data-pagination-endpoint') !== undefined,
    ).length
  )
    throw Error('kantine-programme-continuation');

  const main = one(document, (node) => tag(node, 'main'), 'kantine-programme-main');
  const elements = (/** @type {TransitionHtmlNode} */ node) =>
    (node.children ?? []).filter((child) => child.name !== undefined);
  const [banner, nav, heading, ...cards] = elements(main);
  if (
    !banner ||
    !tag(banner, 'figure') ||
    !nav ||
    !tag(nav, 'nav') ||
    !heading ||
    !tag(heading, 'h1') ||
    clean(heading) !== `Program ${roomName}`
  ) {
    throw Error('kantine-programme-layout');
  }
  const tabUrls = [
    '/en/program/',
    '/en/program/kantine-am-berghain/',
    '/en/program/halle/',
    '/en/program/archive/',
  ];
  const tabs = find(nav, (node) => tag(node, 'a'));
  if (
    tabs.length !== tabUrls.length ||
    tabs.some((tab, index) => attr(tab, 'href') !== tabUrls[index]) ||
    !tabs[1] ||
    !cls(tabs[1], 'text-white')
  )
    throw Error('kantine-programme-tabs');

  /** @type {RowFact[]} */
  const rows = [];
  if (!cards.length) throw Error('kantine-unproven-empty');
  for (const [index, card] of cards.entries()) {
    if (
      !tag(card, 'a') ||
      !cls(card, 'bg-clip-padding') ||
      find(card, (node) => node !== card && tag(node, 'a')).length
    ) {
      throw Error('kantine-programme-card');
    }
    const href = attr(card, 'href')?.trim();
    const id = href ? /^\/en\/event\/(\d+)\/$/.exec(href)?.[1] : null;
    if (href && !id) throw Error('kantine-event-link');
    const fields = elements(card);
    const timing = fields.find((node) => tag(node, 'p'));
    const dateNode =
      timing && elements(timing).find((node) => tag(node, 'span') && cls(node, 'font-bold'));
    const rawDate = dateNode ? clean(dateNode) : '';
    const parts = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(rawDate);
    const date = parts ? helpers.dateFromParts(parts[1] ?? '', parts[2] ?? '', parts[3] ?? '') : '';
    const parsed = new Date(date);
    const valid = Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
    if (
      valid &&
      scope.kind === 'date-bounded' &&
      ((scope.from && date < scope.from) || (scope.to && date > scope.to))
    )
      continue;

    const roomNode = fields.find((node) => tag(node, 'h3'));
    const room = roomNode ? clean(roomNode) : '';
    if (room && room !== roomName) throw Error('kantine-unexpected-room');
    const titleNode = fields.find((node) => tag(node, 'h2'));
    const title = titleNode ? clean(titleNode) : '';
    const clocks = timing ? clean(timing) : '';
    const show = /\bstart\s+(\S+)/.exec(clocks);
    const doors = /\bdoors\s+(\S+)/.exec(clocks);
    rows.push({
      locator: `kantine-card:${index + 1}`,
      title,
      nativeId: id ?? null,
      eventUrl: id ? `https://berghain.berlin/en/event/${id}/` : null,
      rawDateText: rawDate || null,
      show: { date, time: show?.[1] ?? null, rawTimeText: show?.[0] ?? null },
      doors: doors ? { date, time: doors[1] ?? null, rawTimeText: doors[0] ?? null } : null,
      room: room ? location : null,
      noticeText: / - (Rescheduled Show)$/.exec(title)?.[1] ?? null,
    });
  }
  return {
    state: null,
    page: {
      rows,
      links: [],
      termination: rows.length ? 'source-end' : 'explicit-empty',
      emptyEvidence: !rows.length,
      hydrationMatched: true,
      scopeProven: true,
      locationIds: [location],
      evidenceLocator: 'complete-kantine-programme',
    },
  };
}
