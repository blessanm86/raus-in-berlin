/** @param {TransitionInput} input @param {TransitionHelpers} helpers @returns {TransitionResult} */
export function transition(input, helpers) {
  const { source, scope, referenceTime, kind } = input.context;
  const { url, contentType, body, safePaginationHeaders: headers } = input.response;
  const origin = 'https://madameclaude.de';
  const rest = `${origin}/wp-json/`;
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date(referenceTime));
  const from = scope.kind === 'date-bounded' ? scope.from : null;
  const to = scope.kind === 'date-bounded' ? scope.to : null;
  const after = from ? new Date(Date.parse(`${from}T00:00:00Z`) - 1000).toISOString().slice(0, 19) : '';
  const size = 10;
  const fields = 'id,date,link,title,acf.event_date,acf.event_card_title,acf.event_doors_time,acf.event_status,acf.event_tickets_url';
  /** @param {number} page */
  const pageUrl = (page) => `${rest}wp/v2/event?${after ? `after=${encodeURIComponent(after)}&` : ''}orderby=date&order=asc&per_page=${size}&page=${page}&_fields=${fields}`;
  /** @param {number} page @returns {TransitionPage['links']} */
  const next = (page) => [{ url: pageUrl(page), kind: 'page', representation: 'json', reason: null }];
  /** @param {RowFact[]} rows @param {TransitionPage['links']} links @param {TransitionPage['termination']} termination @param {boolean} emptyEvidence @param {string} evidenceLocator @returns {TransitionPage} */
  const page = (rows, links, termination, emptyEvidence, evidenceLocator) => ({
    rows, links, termination, emptyEvidence, evidenceLocator, hydrationMatched: true, scopeProven: true,
    locationIds: ['location:madame-claude'],
  });

  /** @typedef {{pageNumber: number, expectedTotal: number | null, all: string[], seen: string[], lastDate: string, emitted: number}} Progress */
  if (input.state === null) {
    if (kind !== 'page' || url !== source.venuePageUrl || !/^text\/html\b/i.test(contentType ?? '') ||
        !/<\/main>\s*<footer\b/i.test(body)) throw Error('madame-claude-programme-layout');
    const { parseHtml, findNodes, attr, tag, cls } = helpers;
    const doc = parseHtml(body);
    const main = findNodes(doc, (node) => tag(node, 'main') && attr(node, 'id') === 'main');
    const head = findNodes(doc, (node) => tag(node, 'head'))[0];
    if (main.length !== 1 || !main[0] || !head ||
        !findNodes(head, (node) => tag(node, 'link') && attr(node, 'rel') === 'https://api.w.org/' && attr(node, 'href') === rest).length ||
        !findNodes(doc, (node) => tag(node, 'body') && cls(node, 'post-type-archive-event')).length)
      throw Error('madame-claude-programme-layout');
    const cards = findNodes(main[0], (node) => tag(node, 'article') && cls(node, 'type-event'));
    const all = new Set();
    for (const card of cards) {
      const id = /^post-([1-9]\d*)$/.exec(attr(card, 'id') ?? '')?.[1];
      if (!id) throw Error('madame-claude-programme-identity');
      all.add(id);
    }
    if (!all.size && !findNodes(main[0], (node) => cls(node, 'page-title') &&
        helpers.cleanText(helpers.rawNodeText(node)) === 'Nothing yet here.').length)
      throw Error('madame-claude-unproven-empty-programme');
    /** @type {Progress} */
    const state = { pageNumber: 1, expectedTotal: null, all: from && from > today ? [] : [...all],
      seen: [], lastDate: '', emitted: 0 };
    return { state, page: page([], next(1), null, false, 'wordpress-event-archive') };
  }

  const { pageNumber, expectedTotal, all, seen, lastDate, emitted } = /** @type {Progress} */ (input.state);
  if (kind !== 'page' || decodeURIComponent(url) !== decodeURIComponent(pageUrl(pageNumber)) ||
      !/^application\/json\b/i.test(contentType ?? '')) throw Error('madame-claude-api-representation');
  const totalText = headers?.['x-wp-total'] ?? '';
  const pagesText = headers?.['x-wp-totalpages'] ?? '';
  if (!/^(?:0|[1-9]\d*)$/.test(totalText) || !/^(?:0|[1-9]\d*)$/.test(pagesText))
    throw Error('madame-claude-missing-totals');
  const total = Number(totalText), pages = Number(pagesText);
  if (!Number.isSafeInteger(total) || pages !== Math.ceil(total / size) ||
      (expectedTotal !== null && expectedTotal !== total)) throw Error('madame-claude-inconsistent-totals');
  if (pages >= source.maxRequests) throw Error('madame-claude-pagination-cap');
  const remaining = pageNumber < pages;
  const continuation = [...(headers?.link ?? '').matchAll(/<([^<>]+)>\s*;\s*rel="next"/g)];
  if (remaining ? continuation.length !== 1 || decodeURIComponent(continuation[0]?.[1] ?? '') !==
      decodeURIComponent(pageUrl(pageNumber + 1)) : continuation.length)
    throw Error('madame-claude-inconsistent-continuation');
  const items = JSON.parse(body);
  if (!Array.isArray(items) || items.length !== Math.min(size, total - seen.length))
    throw Error('madame-claude-inconsistent-page-size');

  /** @param {unknown} value */
  const text = (value) => typeof value === 'string' ? helpers.cleanText(value) : '';
  const ids = new Set(seen);
  let last = lastDate;
  /** @type {RowFact[]} */
  const rows = [];
  for (const item of items) {
    if (!Number.isSafeInteger(item?.id) || item.id < 1 || ids.has(String(item.id)))
      throw Error('madame-claude-duplicate-or-missing-id');
    const id = String(item.id);
    ids.add(id);
    const wp = text(item.date), acf = text(item.acf?.event_date);
    const clockShape = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/;
    const timestamp = clockShape.test(wp) ? wp : acf.replace(' ', 'T');
    const date = clockShape.test(timestamp) ? timestamp.slice(0, 10) : '';
    if (clockShape.test(wp)) {
      if (wp < last || (after && wp <= after)) throw Error('madame-claude-api-date-order');
      last = wp;
    }
    if (date && ((from && date < from) || (to && date > to))) continue;
    const dateAgrees = !wp || !acf || wp === acf.replace(' ', 'T');
    const door = text(item.acf?.event_doors_time);
    const eventUrl = text(item.link);
    const status = text(item.acf?.event_status);
    const ticket = text(item.acf?.event_tickets_url);
    rows.push({
      nativeId: `post-${id}`, locator: `wp-event:${id}`,
      title: text(item.acf?.event_card_title) || helpers.cleanText(helpers.decodeEntities(text(item.title?.rendered))),
      show: { date: dateAgrees ? date : '', time: date ? timestamp.slice(11, 16) : null },
      rawDateText: acf || wp,
      doors: date && door ? { date, time: door.replace(/^(\d{2}:\d{2}):00$/, '$1'), rawTimeText: door } : null,
      eventUrl: eventUrl && !/^https:\/\/madameclaude\.de\/event\/[a-z0-9_%.-]+\/$/i.test(eventUrl) ? 'invalid:' : eventUrl || null,
      noticeText: status && status !== 'Scheduled' ? status : null,
      ticketUrls: ticket ? [ticket] : [],
    });
  }
  if (!remaining && all.some((id) => !ids.has(id))) throw Error('madame-claude-programme-api-mismatch');
  const empty = !remaining && emitted + rows.length === 0;
  return {
    state: remaining ? { pageNumber: pageNumber + 1, expectedTotal: total, all, seen: [...ids],
      lastDate: last, emitted: emitted + rows.length } : null,
    page: page(rows, remaining ? next(pageNumber + 1) : [], remaining ? null : empty ? 'explicit-empty' : 'source-end',
      empty, `wp-event-page:${pageNumber}/${pages};total:${total}`),
  };
}
