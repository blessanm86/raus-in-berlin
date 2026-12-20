const programme = 'https://quasimodo.club/events';
const inventory = '.em-events-list-grouped';

/** @param {TransitionInput} input @param {TransitionHelpers} helpers @returns {TransitionResult} */
export function transition(input, helpers) {
  const { attr, cls, tag, parseHtml, dateFromParts } = helpers;
  const {
    response,
    context: { kind, scope, source },
  } = input;
  if (
    kind !== 'page' ||
    response.url !== programme ||
    !/^text\/html(?:;|$)/i.test(response.contentType ?? '') ||
    !/<\/html\s*>\s*$/i.test(response.body)
  )
    throw Error('quasimodo-representation');

  const root = parseHtml(response.body);
  const html = helpers.createHtmlReaders({
    hidden: (node) => attr(node, 'hidden') !== undefined || attr(node, 'aria-hidden') === 'true',
    isBlock: (node) => tag(node, 'br'),
  });
  const view = html.one(
    root,
    (node) => cls(node, 'em-view-container') && attr(node, 'data-view') === 'list-grouped',
    'quasimodo-programme-view',
  );
  const list = html.one(
    view,
    (node) => cls(node, 'em-events-list-grouped'),
    'quasimodo-programme-inventory',
  );
  if (
    /;\s*rel\s*=\s*(?:"(?:[^"\s]+\s+)*next(?:\s+[^"\s]+)*"|next(?=\s*(?:[;,]|$)))/i.test(
      response.safePaginationHeaders?.link ?? '',
    ) ||
    html.find(root, (node) => (attr(node, 'rel') ?? '').split(/\s+/).includes('next'), true)
      .length ||
    html.find(
      view,
      (node) => cls(node, 'em-pagination') || cls(node, 'pagination') || cls(node, 'load-more'),
      true,
    ).length
  )
    throw Error('quasimodo-unresolved-continuation');

  const cards = html
    .find(list, (node) => tag(node, 'ul') && cls(node, 'events'))
    .flatMap((group) => (group.children ?? []).filter((node) => tag(node, 'li')));
  if (!cards.length) throw Error('quasimodo-programme-no-cards');
  /** @type {RowFact[]} */
  const rows = [];
  for (const [index, card] of cards.entries()) {
    const [item] = html.find(card, (node) => tag(node, 'a') && cls(node, 'event-item'));
    const href = item ? attr(item, 'href')?.trim() : undefined;
    const event = /^(?:https:\/\/quasimodo\.club)?(\/events\/[a-z0-9-]+-([1-9]\d*))\/?$/i.exec(
      href ?? '',
    );
    const [title] = html.find(card, (node) => cls(node, 'event-title'));
    const [mobile] = html.find(card, (node) => cls(node, 'event-data') && cls(node, 'visible-xs'));
    const [dateNode] = mobile ? html.find(mobile, (node) => cls(node, 'date')) : [];
    const raw = dateNode ? html.clean(dateNode) : '';
    const slot = /^(\d{2})\.(\d{2})\.(\d{4})(?:\s*-\s*(.*))?$/.exec(raw);
    const day = slot?.[1] && slot[2] && slot[3] ? dateFromParts(slot[1], slot[2], slot[3]) : '';
    const utc = new Date(day);
    const date =
      Number.isFinite(utc.getTime()) && utc.toISOString().slice(0, 10) === day ? day : '';
    if (
      date &&
      scope.kind === 'date-bounded' &&
      ((scope.from && date < scope.from) || (scope.to && date > scope.to))
    )
      continue;

    const [notice] = html.find(card, (node) => cls(node, 'canceled'));
    const tickets = html
      .find(card, (node) => tag(node, 'a') && cls(node, 'ticket'))
      .map((node) => attr(node, 'href') ?? '')
      .filter((url) => /^https:\/\//i.test(url));
    rows.push({
      title: title ? html.clean(title) : '',
      locator: event?.[2] ? `${inventory} event ${event[2]}` : `${inventory} card ${index + 1}`,
      rawDateText: slot ? `${slot[1]}.${slot[2]}.${slot[3]}` : raw || null,
      show: { date, time: slot?.[4] || null, rawTimeText: slot?.[4] || null },
      nativeId: event?.[2] ?? null,
      // A rejected claimed target must not silently turn into the missing-link fallback.
      eventUrl: event?.[1] ? `https://quasimodo.club${event[1]}` : href ? 'about:blank' : null,
      noticeText: notice ? html.clean(notice) : null,
      ticketUrls: tickets,
    });
  }
  return {
    state: null,
    page: {
      rows,
      links: [],
      termination: 'source-end',
      emptyEvidence: rows.length === 0,
      hydrationMatched: true,
      scopeProven: true,
      locationIds: [...source.servedLocationIds],
      evidenceLocator: inventory,
    },
  };
}
