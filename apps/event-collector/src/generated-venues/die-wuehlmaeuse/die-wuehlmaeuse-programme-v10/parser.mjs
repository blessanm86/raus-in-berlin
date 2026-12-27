const programme = 'https://wuehlmaeuse.de/veranstaltungen/';
const monthCodes = ['JA', 'FE', 'MA', 'AP', 'MI', 'JN', 'JL', 'AU', 'SE', 'OK', 'NO', 'DE'];
const eventPath =
  /^(?:https:\/\/wuehlmaeuse\.de)?\/veranstaltung\/[a-z0-9_-]+(?:\/ticket\/(\d+))?\/?$/i;

/** @param {string} key */
function monthOf(key) {
  const index = monthCodes.indexOf(key.slice(0, 2));
  if (index < 0 || !/^[A-Z]{2}\d{2}$/.test(key)) throw Error('wuehlmaeuse-month-code');
  return `20${key.slice(2)}-${String(index + 1).padStart(2, '0')}`;
}

/** @typedef {{ pending: string[], hadRows: boolean }} Cursor */
/** @param {TransitionInput} input @param {TransitionHelpers} helpers @returns {TransitionResult} */
export function transition(
  { response, state, context: { scope, referenceTime, source } },
  helpers,
) {
  const cursor = /** @type {Cursor | null} */ (state);
  const selected = cursor?.pending[0] ?? '';
  const { url, body, contentType } = response;
  if (
    url !== (selected ? `${programme}?month=${selected}` : programme) ||
    !/^text\/html\b/i.test(contentType ?? '') ||
    !/<\/html>\s*$/i.test(body)
  ) {
    throw Error('wuehlmaeuse-programme-response');
  }
  const { attr, cls, tag, parseHtml, rawNodeText, dateFromParts } = helpers;
  const { find, one, clean } = helpers.createHtmlReaders({
    hidden: (node) => tag(node, 'script') || tag(node, 'style'),
    isBlock: (node) => tag(node, 'p'),
  });
  const doc = parseHtml(body);
  const [script, extraScript] = find(
    doc,
    (node) => tag(node, 'script') && /\bvar known_months\s*=/.test(rawNodeText(node)),
    true,
  );
  if (!script || extraScript) throw Error('wuehlmaeuse-month-inventory');
  const menu = rawNodeText(script);
  const inventory =
    /\bvar known_months\s*=\s*\[\s*((?:'(?:[A-Z]{2}\d{2})?'\s*(?:,\s*'(?:[A-Z]{2}\d{2})?'\s*)*)?)\];/.exec(
      menu,
    )?.[1];
  if (
    inventory === undefined ||
    /\bvar selected_month\s*=\s*'([^']*)';/.exec(menu)?.[1] !== selected ||
    /\brel\s*=\s*["']?next\b/i.test(response.safePaginationHeaders?.link ?? '') ||
    find(doc, (node) => /(?:^|\s)next(?:\s|$)/i.test(attr(node, 'rel') ?? '')).length
  ) {
    throw Error('wuehlmaeuse-month-selection');
  }
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(
    Date.parse(referenceTime),
  );
  const currentMonth = today.slice(0, 7);
  const month = selected ? monthOf(selected) : currentMonth;
  const end = scope.kind === 'date-bounded' ? scope.to : null;
  const start =
    scope.kind === 'date-bounded' && scope.from && scope.from > today ? scope.from : today;
  const laterMonths = [
    ...new Set([...inventory.matchAll(/'[A-Z]{2}\d{2}'/g)].map(([key]) => key.slice(1, -1))),
  ]
    .map((key) => ({ key, month: monthOf(key) }))
    .filter(
      ({ month }) =>
        month > currentMonth && month >= start.slice(0, 7) && (!end || month <= end.slice(0, 7)),
    )
    .sort((a, b) => a.month.localeCompare(b.month))
    .map(({ key }) => key);
  if (
    cursor &&
    (!laterMonths.includes(selected) ||
      laterMonths.slice(laterMonths.indexOf(selected)).join() !== cursor.pending.join())
  ) {
    throw Error('wuehlmaeuse-month-inventory-changed');
  }
  const pending = cursor ? cursor.pending.slice(1) : laterMonths;
  const list = one(doc, (node) => cls(node, 'veranstaltungen-list'), 'wuehlmaeuse-programme-list');
  const cards = (list.children ?? []).filter((node) => node.type === 'tag');
  const explicitEmpty =
    !cards.length &&
    find(
      doc,
      (node) =>
        tag(node, 'h1') &&
        clean(node) === 'Leider konnten in diesem Monat keine Veranstaltungen gefunden werden.',
    ).length > 0;
  /** @param {TransitionHtmlNode} card @param {string} id */
  const widget = (card, id) => find(card, (node) => cls(node, `elementor-element-${id}`))[0];
  /** @param {TransitionHtmlNode | undefined} node */
  const heading = (node) => node && find(node, (child) => cls(child, 'elementor-heading-title'))[0];
  /** @type {RowFact[]} */
  const rows = [];
  let hasMonthDate = false;
  for (const [index, card] of cards.entries()) {
    const titleNode = heading(widget(card, 'bfd4327'));
    const when = heading(widget(card, 'e322513'));
    const dateNode = when && find(when, (node) => tag(node, 'b'))[0];
    const rawDateText = dateNode ? clean(dateNode) : '';
    const date = /^(?:[\p{L}]{2}\.\s+)?(\d{1,2})\.(\d{1,2})\.(\d{4})$/u.exec(rawDateText);
    const day = date?.[1] && date[2] && date[3] ? dateFromParts(date[1], date[2], date[3]) : '';
    if (day && !day.startsWith(`${month}-`)) throw Error('wuehlmaeuse-card-month');
    hasMonthDate ||= Boolean(day);
    const title = titleNode ? clean(titleNode) : '';
    if (cls(card, 'd2m-spielfrei-tag')) {
      if (!day || title !== 'Heute findet keine Vorstellung statt')
        throw Error('wuehlmaeuse-no-show-card');
      continue;
    }
    if (!tag(card, 'a') && !cls(card, 'elementor-location-archive'))
      throw Error('wuehlmaeuse-card-layout');
    if (day && (day < start || (end && day > end))) continue;
    const rawTimeText = when && rawDateText ? clean(when).slice(rawDateText.length).trim() : '';
    const time = /^([01]?\d|2[0-3]):([0-5]\d)\s*Uhr$/i.exec(rawTimeText);
    const titleLinks = titleNode ? find(titleNode, (node) => tag(node, 'a')) : [];
    const links = tag(card, 'a') ? [card] : titleLinks;
    const hrefs = [...new Set(links.map((node) => (attr(node, 'href') ?? '').trim()))];
    const href = hrefs[0] ?? '';
    const event = hrefs.length === 1 ? eventPath.exec(href) : null;
    const availability = heading(widget(card, '466bc77'));
    const booking = heading(widget(card, 'f0106b7'));
    const bookingLinks = booking ? find(booking, (node) => tag(node, 'a')) : [];
    const copy = availability ? clean(availability) : '';
    const externalBooking =
      booking && /^Tickets ausschließlich erhältlich bei$/i.test(clean(booking));
    const ticketUrls = bookingLinks.flatMap((node) => {
      const link = attr(node, 'href');
      return link ? [link] : [];
    });
    const priced = /^Tickets ab\s/i.test(copy);
    if (event?.[1] && priced) ticketUrls.push(href);
    rows.push({
      title,
      locator: `.veranstaltungen-list card ${index + 1}`,
      rawDateText: rawDateText || null,
      show: {
        date: day,
        time: time?.[1] ? `${time[1].padStart(2, '0')}:${time[2]}` : null,
        rawTimeText: rawTimeText || null,
      },
      eventUrl: event ? href : links.length ? 'about:invalid' : null,
      nativeId: event?.[1] ?? null,
      ticketUrls,
      noticeText: copy && !priced && !externalBooking ? copy : null,
    });
  }
  if (!hasMonthDate && !explicitEmpty) throw Error('wuehlmaeuse-programme-rows');
  const hadRows = Boolean(cursor?.hadRows || rows.length);
  const next = pending[0];
  return {
    state: { pending, hadRows },
    page: {
      rows,
      links: next
        ? [
            {
              url: `${programme}?month=${next}`,
              kind: 'month',
              representation: 'html',
              reason: null,
            },
          ]
        : [],
      termination: next ? null : hadRows ? 'source-end' : 'explicit-empty',
      emptyEvidence: !next && !hadRows,
      hydrationMatched: true,
      scopeProven: true,
      evidenceLocator: '.veranstaltungen-list',
      locationIds: [...source.servedLocationIds],
    },
  };
}
