const host = 'https://www.bar-jeder-vernunft.de';

/** @param {TransitionInput} input @param {TransitionHelpers} helpers @returns {TransitionResult} */
export function transition(input, helpers) {
  const {
    response,
    context: { kind, scope, source },
  } = input;
  const { attr, cls, tag, rawNodeText, cleanText, decodeEntities } = helpers;
  const { find, one } = helpers.createHtmlReaders({ hidden: () => false, isBlock: () => false });
  if (kind !== 'page' || !/^text\/html\b/i.test(response.contentType ?? ''))
    throw Error('bar-jeder-vernunft-representation');

  const doc = helpers.parseHtml(response.body);
  const calendar = one(doc, (n) => cls(n, 'calendar-list'), 'bar-jeder-vernunft-calendar');
  const picker = one(
    calendar,
    (n) => attr(n, 'id') === 'calendar-date-picker-calendar',
    'bar-jeder-vernunft-date-picker',
  );
  /** @type {unknown} */
  const dates = JSON.parse(attr(picker, 'data-active-dates') ?? 'null');
  if (
    !Array.isArray(dates) ||
    dates.some((date) => typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date))
  )
    throw Error('bar-jeder-vernunft-active-dates');
  /** @type {string[]} */
  const active = [...new Set(dates)].sort();

  const state =
    /** @type {{ endpoint: string; page: number; active: string[]; pending: string[]; emitted: boolean } | null} */ (
      input.state
    );
  const page = state?.page ?? 1;
  const root = state
    ? null
    : one(calendar, (n) => cls(n, 'partial-render'), 'bar-jeder-vernunft-loader');
  const endpoint = state?.endpoint ?? (root && attr(root, 'data-render-partial-url'));
  if (
    response.url !==
      (state ? `${host}${state.endpoint}&currentPage=${page}` : source.entryUrls[0]) ||
    (state && active.join() !== state.active.join())
  )
    throw Error('bar-jeder-vernunft-pagination-disagreement');

  const selector = state ? 'ajax-list' : 'calendar-event-list';
  const inventory = one(root ?? calendar, (n) => cls(n, selector), 'bar-jeder-vernunft-inventory');
  const cards = find(inventory, (n) => cls(n, 'card-type-calendar'));
  const entries = find(inventory, (n) => cls(n, 'events-list')).flatMap((group) => {
    const children = (group.children ?? []).filter((n) => n.name);
    return children.flatMap((card, index) =>
      cls(card, 'card-type-calendar') ? [{ card, script: children[index + 1] }] : [],
    );
  });
  const empty = !(inventory.children ?? []).some(
    (n) => n.name || (n.type === 'text' && n.data?.trim()),
  );
  if (
    (!cards.length && !empty) ||
    entries.length !== cards.length ||
    find(inventory, (n) => tag(n, 'script') && attr(n, 'type') === 'application/ld+json').length !==
      cards.length
  )
    throw Error('bar-jeder-vernunft-unreadable-inventory');
  const pending = new Set(state?.pending ?? active);
  /** @type {RowFact[]} */
  const rows = [];
  for (const [index, { card, script }] of entries.entries()) {
    // Each dated card has its own adjacent JSON-LD sibling within the month group.
    if (!script || !tag(script, 'script') || attr(script, 'type') !== 'application/ld+json')
      throw Error('bar-jeder-vernunft-event-jsonld');
    const event = JSON.parse(rawNodeText(script));
    if (event?.['@type'] !== 'Event') throw Error('bar-jeder-vernunft-event-type');
    const start = typeof event.startDate === 'string' ? event.startDate : '';
    const date = /^\d{4}-\d{2}-\d{2}(?:T|$)/.test(start) ? start.slice(0, 10) : '';
    const time = /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d/.test(start)
      ? start.slice(11, 16)
      : null;
    if (date && !active.includes(date)) throw Error('bar-jeder-vernunft-unadvertised-date');
    pending.delete(date);
    if (
      date &&
      scope.kind === 'date-bounded' &&
      ((scope.from && date < scope.from) || (scope.to && date > scope.to))
    )
      continue;

    const links = find(card, (n) => tag(n, 'a'));
    const info = links.find((n) => cleanText(rawNodeText(n)) === 'Info');
    const title = typeof event.name === 'string' ? cleanText(decodeEntities(event.name)) : '';
    const eventUrl = event.url || (info && attr(info, 'href')) || null;
    const production =
      typeof eventUrl === 'string'
        ? /^(?:https:\/\/www\.bar-jeder-vernunft\.de)?\/de\/programm\/programmuebersicht\/([^/?#]+)\.html$/.exec(
            eventUrl,
          )?.[1]
        : undefined;
    const ticketUrls = links.flatMap((n) => {
      const href = attr(n, 'href');
      return attr(n, 'data-ticketing') === '1' &&
        href?.startsWith('https://tickets.bar-jeder-vernunft.de/')
        ? [href]
        : [];
    });
    const notice = find(card, (n) => cls(n, 'badge') && cls(n, 'text-bg-light'))[0];
    const noticeText = notice ? cleanText(rawNodeText(notice)) : null;
    const room = event.location?.name;
    if ((room && room !== 'Bar jeder Vernunft') || /^verlegt\b/i.test(noticeText ?? ''))
      throw Error('bar-jeder-vernunft-unregistered-location');
    rows.push({
      title,
      locator: `.${selector} .card-type-calendar[${index + 1}]`,
      rawDateText: start || null,
      show: { date, time, rawTimeText: time },
      room: room ? 'location:bar-jeder-vernunft' : null,
      eventUrl: eventUrl === null || production ? eventUrl : 'about:invalid',
      // Booking IDs are absent before ticket sales. The same show path and slot survive that change.
      nativeId: production && date ? `${production}:${date}${time ? `T${time}` : ''}` : null,
      noticeText: noticeText || null,
      ticketUrls,
    });
  }

  const next = state
    ? attr(inventory, 'data-next-page')
    : root && find(root, (n) => cls(n, 'ajax-list-navigation')).length
      ? '2'
      : undefined;
  // The site's loader stops on zero children even when the server sends data-next-page.
  const more = !empty && next !== undefined;
  if (
    more &&
    (next !== String(page + 1) ||
      !endpoint ||
      !/^\/de\/programm\/kalender\.html\?renderPartialKey=[a-f0-9]+$/.test(endpoint))
  )
    throw Error('bar-jeder-vernunft-invalid-continuation');
  if (!more && pending.size) throw Error('bar-jeder-vernunft-missing-advertised-dates');
  const emitted = state?.emitted === true || rows.length > 0;
  return {
    state:
      more && endpoint
        ? { endpoint, page: page + 1, active, pending: [...pending], emitted }
        : null,
    page: {
      rows,
      links: more
        ? [
            {
              url: `${host}${endpoint}&currentPage=${next}`,
              kind: 'page',
              representation: 'html',
              reason: null,
            },
          ]
        : [],
      termination: more ? null : emitted ? 'source-end' : 'explicit-empty',
      emptyEvidence: !more && !emitted,
      hydrationMatched: true,
      scopeProven: true,
      locationIds: [...source.servedLocationIds],
      evidenceLocator: `#calendar-date-picker-calendar; .${selector}`,
    },
  };
}
