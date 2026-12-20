const programme = 'https://www.mehringhoftheater.de/programm/';
const months = ['januar', 'februar', 'maerz', 'april', 'mai', 'juni', 'juli', 'august', 'september', 'oktober', 'november', 'dezember'];
const ticket = /^https:\/\/tickets\.mehringhoftheater\.de\/produkte\/(\d+)-[^/?#\s]+-berlin-am-(\d{2})-(\d{2})-(\d{4})\/?$/i;
const dateCell = /^(\d{1,2})\.(\d{1,2})\.(?:(\d{4})\b)?(?:\s+(.*))?$/;
const noShow = /^keine Vorstellung[.!]?$/i;

/** @param {string} slug */
function monthOf(slug) {
  const match = /^([a-zä]+)-(\d{4})\/$/.exec(slug);
  if (!match?.[1]) return '';
  const index = months.indexOf(match[1].replace('ä', 'ae'));
  return index === -1 ? '' : `${match[2]}-${String(index + 1).padStart(2, '0')}`;
}

/** @typedef {{ queued: string[], hadRows: boolean, rootMonth: string }} Cursor */
/** @param {TransitionInput} input @param {TransitionHelpers} helpers @returns {TransitionResult} */
export function transition({ response, state, context: { scope, referenceTime } }, helpers) {
  const cursor = /** @type {Cursor | null} */ (state);
  const { url, body, contentType } = response;
  const fromPath = url.startsWith(programme) ? monthOf(url.slice(programme.length)) : '';
  if ((!cursor ? url !== programme : !fromPath || !cursor.queued.includes(url)) ||
      !/^text\/html\b/i.test(contentType ?? '') || !/<\/html>\s*$/i.test(body)) {
    throw Error('mehringhof-programme-response');
  }

  const { attr, tag, parseHtml, dateFromParts } = helpers;
  const { find, one, clean } = helpers.createHtmlReaders({ hidden: (node) => tag(node, 'script') || tag(node, 'style'), isBlock: (node) => tag(node, 'br') });
  const doc = parseHtml(body);
  const content = one(doc, (node) => attr(node, 'id') === 'content_area', 'mehringhof-programme-content');
  /** @param {TransitionHtmlNode} row */
  const cells = (row) => (row.children ?? []).filter((node) => tag(node, 'td') || tag(node, 'th'));
  const table = one(content, (node) => {
    if (!tag(node, 'table')) return false;
    const first = find(node, (child) => tag(child, 'tr'))[0];
    return Boolean(first && /^Datum Künstlerin \/ Programm Karten$/i.test(cells(first).map(clean).join(' ')));
  }, 'mehringhof-programme-table');
  const tableRows = find(table, (node) => tag(node, 'tr')).slice(1);
  if (!tableRows.length) throw Error('mehringhof-programme-rows');
  const soldOut = find(content, (node) => tag(node, 'td') && /^ausverkauft$/i.test(clean(node)))[0];
  /** @param {TransitionHtmlNode} node */
  const color = (node) => /(?:^|;)\s*background-color:\s*([^;]+);?/i.exec(attr(node, 'style') ?? '')?.[1]?.replace(/\s/g, '').toLowerCase();
  const soldOutColor = soldOut && color(soldOut);

  const listings = tableRows.map((row, index) => {
    const [when, show, cards, extra] = cells(row);
    if (!when || !show || !cards || extra) throw Error('mehringhof-programme-columns');
    const raw = clean(when);
    const date = dateCell.exec(raw);
    const anchors = find(show, (node) => tag(node, 'a'));
    const [link, extraLink] = anchors;
    const href = link ? (attr(link, 'href') ?? '').trim() : '';
    return { raw, date, show, cards, link, href, invalidLink: extraLink || (link && !/^(?:https?:\/\/|\/(?!\/))[^\s\\]+$/i.test(href)), product: ticket.exec(href), locator: `programme-row-${index + 2}` };
  });
  // The unversioned root's heading can be stale. Anchor its month in dated rows,
  // then use that month for unlinked rows (including earlier days of this month).
  const monthNumber = listings.find(({ date }) => date?.[2])?.date?.[2]?.padStart(2, '0');
  if (!monthNumber) throw Error('mehringhof-programme-month');
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(Date.parse(referenceTime));
  const calendarYear = Number(today.slice(0, 4));
  const anchors = new Set(listings.flatMap(({ date, product }) => {
    if (!date?.[1] || !date[2] || date[2].padStart(2, '0') !== monthNumber) return [];
    if (date[3]) return [date[3]];
    return product?.[2] === date[1].padStart(2, '0') && product[3] === monthNumber && product[4] ? [product[4]] : [];
  }));
  if (!fromPath && anchors.size > 1) throw Error('mehringhof-root-year-conflict');
  const [year] = anchors;
  const month = fromPath || `${year ?? calendarYear + Number(monthNumber < today.slice(5, 7))}-${monthNumber}`;
  if (!month.endsWith(`-${monthNumber}`) || (cursor && month < cursor.rootMonth)) throw Error('mehringhof-programme-month');

  /** @type {RowFact[]} */
  const rows = [];
  for (const { raw, date, show, cards, link, href, invalidLink, product, locator } of listings) {
    const copy = clean(show);
    if (noShow.test(copy) && date && !link) continue;
    const day = date?.[1] && date[2]?.padStart(2, '0') === monthNumber &&
      (!date[3] || date[3] === month.slice(0, 4)) &&
      (!product || (product[2] === date[1].padStart(2, '0') && product[3] === monthNumber && product[4] === month.slice(0, 4)))
      ? dateFromParts(date[1], monthNumber, month.slice(0, 4)) : '';
    if (day && (day < today || (scope.kind === 'date-bounded' && ((scope.from && day < scope.from) || (scope.to && day > scope.to))))) continue;
    const rawTimeText = date?.[4] ?? null;
    const time = /^([01]?\d|2[0-3])(?:[:.]([0-5]\d))?\s*Uhr$/i.exec(rawTimeText ?? '');
    const cardCopy = clean(cards);
    const title = link ? clean(link) : copy;
    const adjoining = link && title && copy.startsWith(title) ? copy.slice(title.length).trim() : '';
    const noticeText = (cardCopy && cardCopy !== '-' ? cardCopy : adjoining) || (soldOut && soldOutColor && color(cards) === soldOutColor ? clean(soldOut) : null);
    rows.push({
      title, locator, rawDateText: raw,
      show: { date: day, time: time?.[1] ? `${time[1].padStart(2, '0')}:${time[2] ?? '00'}` : null, rawTimeText },
      nativeId: product?.[1] ?? null,
      eventUrl: invalidLink ? 'about:invalid' : href || null,
      ticketUrls: product ? [href] : [],
      room: null,
      noticeText,
    });
  }

  const known = new Set(cursor?.queued ?? [programme]);
  const linked = new Map();
  if (/\brel\s*=\s*["']?next\b/i.test(response.safePaginationHeaders?.link ?? '')) throw Error('mehringhof-programme-continuation');
  for (const node of find(doc, (item) => tag(item, 'a') || tag(item, 'link'))) {
    const href = (attr(node, 'href') ?? '').trim();
    const path = href.startsWith('/programm/') ? programme + href.slice('/programm/'.length) : href;
    const isNext = (attr(node, 'rel') ?? '').split(/\s+/).includes('next');
    if (!path.startsWith(programme) || path === programme) {
      if (isNext) throw Error('mehringhof-programme-continuation');
      continue;
    }
    const linkedMonth = monthOf(path.slice(programme.length));
    if (!linkedMonth) throw Error('mehringhof-programme-continuation');
    if (!known.has(path) && linkedMonth > (cursor?.rootMonth ?? month)) linked.set(path, linkedMonth);
  }
  const next = [...linked.keys()].sort((a, b) => String(linked.get(a)).localeCompare(String(linked.get(b))));
  const hadRows = Boolean(cursor?.hadRows || rows.length);
  const done = next.length === 0;
  return {
    state: { queued: [...known, ...next], hadRows, rootMonth: cursor?.rootMonth ?? month },
    page: {
      rows,
      links: next.map((url) => ({ url, kind: 'month', representation: 'html', reason: null })),
      termination: done ? (hadRows ? 'source-end' : 'explicit-empty') : null,
      emptyEvidence: done && !hadRows,
      hydrationMatched: true,
      scopeProven: true,
      evidenceLocator: '#content_area programme table',
      locationIds: ['location:mehringhof-theater'],
    },
  };
}
