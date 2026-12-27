const origin = 'https://panda-platforma.berlin';
const programmePath = '/veranstaltungen-in-berlin/';

/** @param {string} label */
function berlinDate(label) {
  const [, day, month, year] = /^(\d{2})\/(\d{2})\/(\d{2})$/.exec(label) ?? [];
  if (!day || !month || !year) return '';
  const date = `20${year}-${month}-${day}`;
  const parsed = new Date(date);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date ? date : '';
}

/** @param {TransitionInput} input @param {TransitionHelpers} helpers @returns {TransitionResult} */
export function transition(input, helpers) {
  const { response, context: { kind, scope, source, referenceTime } } = input;
  const gallery = response.url === source.entryUrls[0];
  const pageNumber = response.url === origin + programmePath ? 1 :
    Number(/^https:\/\/panda-platforma\.berlin\/veranstaltungen-in-berlin\/\?pno=([2-9]|[1-9]\d+)$/.exec(response.url)?.[1]);
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(Date.parse(referenceTime));
  if (kind !== 'page' || (!gallery && !Number.isSafeInteger(pageNumber)) ||
      scope.kind !== 'date-bounded' || !scope.from || scope.from < today ||
      !/^text\/html\b/i.test(response.contentType ?? '') || !/<\/html\s*>/i.test(response.body) ||
      /rel\s*=\s*"?next\b/i.test(response.safePaginationHeaders?.link ?? '')) {
    throw Error('panda-programme-representation');
  }

  const { attr, cls, tag } = helpers;
  const { find, one, clean } = helpers.createHtmlReaders({ hidden: () => false, isBlock: (n) => tag(n, 'br') });
  // Browsers close the gallery template's banner comment at --!>; the HTML helper does not.
  const doc = helpers.parseHtml(gallery ? response.body.replaceAll('--!>', '-->') : response.body);
  const inventory = gallery ? '#panda-exhibitions' : '#em-wrapper [data-view="list"]';
  const root = gallery
    ? one(doc, (n) => attr(n, 'id') === 'panda-exhibitions', 'panda-gallery-missing')
    : one(one(doc, (n) => attr(n, 'id') === 'em-wrapper', 'panda-programme-missing'),
      (n) => attr(n, 'data-view') === 'list', 'panda-programme-list-missing');
  /** @type {TransitionPage['links']} */
  const links = [];
  /** @type {readonly TransitionHtmlNode[]} */
  let cards;
  if (gallery) {
    cards = find(root, (n) => cls(n, 'panda-exhibition-item'));
    if (!cards.length || find(root, (n) => cls(n, 'next') || attr(n, 'rel') === 'next').length)
      throw Error('panda-gallery-incomplete');
  } else {
    const [table, extraTable] = find(root, (n) => tag(n, 'table') && cls(n, 'events-table'));
    const [pager, extraPager] = find(root, (n) => cls(n, 'em-pagination'));
    if (extraTable || extraPager) throw Error('panda-programme-layout');
    if (!table) {
      if (pageNumber !== 1 || pager || !/^(?:Keine Veranstaltungen|No Events)$/i.test(clean(root)))
        throw Error('panda-programme-inventory');
      cards = [];
    } else {
      const body = one(table, (n) => tag(n, 'tbody'), 'panda-programme-rows');
      cards = find(body, (n) => tag(n, 'tr'));
      if (!cards.length) throw Error('panda-programme-inventory');
    }
    if (!pager && pageNumber !== 1) throw Error('panda-pager-missing');
    if (pager) {
      const current = one(pager, (n) => cls(n, 'current'), 'panda-current-page');
      if (clean(current) !== String(pageNumber)) throw Error('panda-current-page');
      const [next, extraNext] = find(pager, (n) => cls(n, 'next') || attr(n, 'rel') === 'next');
      const forward = find(pager, (n) => tag(n, 'a') && /^\d+$/.test(clean(n)) && Number(clean(n)) > pageNumber);
      if (extraNext || (!next && forward.length)) throw Error('panda-next-page');
      if (next) {
        const path = `${programmePath}?pno=${pageNumber + 1}`;
        const href = attr(next, 'href');
        if (!tag(next, 'a') || (href !== path && href !== origin + path)) throw Error('panda-next-page');
        links.push({ url: origin + path, kind: 'page', representation: 'html', reason: null });
      }
    }
  }

  const state = input.state && typeof input.state === 'object' && 'galleryPosts' in input.state ? input.state : null;
  const galleryPosts = /** @type {Record<string, { title: string, end: string | null }>} */ (state?.galleryPosts ?? {});
  /** @type {RowFact[]} */
  const rows = [];
  for (const [index, card] of cards.entries()) {
    const [dateNode] = find(card, (n) => cls(n, gallery ? 'exhibition-dates' : 'event-date-time'));
    const [titleNode] = find(card, (n) => cls(n, gallery ? 'exhibition-title' : 'event-details'));
    const dateText = dateNode ? clean(dateNode) : '';
    const [, startText = '', listedEnd] = /^(\d{2}\/\d{2}\/\d{2})(?:\s*[-–—]\s*(\d{2}\/\d{2}\/\d{2}))?(?:\s+\d{1,2}:\d{2})?$/.exec(dateText) ?? [];
    const start = berlinDate(startText);
    if (start && (start < scope.from || (scope.to && start > scope.to))) continue;

    const title = titleNode ? clean(titleNode) : '';
    const urls = new Set(titleNode ? find(titleNode, (n) => tag(n, 'a') && attr(n, 'href') !== undefined)
      .map((n) => attr(n, 'href')?.trim()) : []);
    const [href] = urls;
    const path = urls.size === 1 ? /^(?:https:\/\/panda-platforma\.berlin)?(\/events\/[^/?#\s]+)\/?$/.exec(href ?? '')?.[1] : undefined;
    const url = path ? `${origin}${path}/` : null;
    // Only a matching post and Berlin start can borrow the gallery's end or title typography.
    const postKey = `${url}|${start}`;
    const galleryPost = !gallery && url && start ? galleryPosts[postKey] : undefined;
    const endText = listedEnd ?? galleryPost?.end;
    const end = endText ? berlinDate(endText) : '';
    const date = !endText || (end && end >= start) ? start : '';
    if (gallery && url && date && (listedEnd || /["“”]/.test(title))) {
      galleryPosts[postKey] = { title, end: listedEnd ?? null };
    }
    rows.push({
      locator: path ? `${path}/` : `${gallery ? 'exhibition' : 'programme'}-row-${index + 1}`,
      // Keep the gallery's literal title. The host still compares the complete facts and joins evidence.
      title: galleryPost && title.replace(/[“”]/g, '"') === galleryPost.title.replace(/[“”]/g, '"')
        ? galleryPost.title : title,
      show: { date, time: null },
      ...(end && { end: { date: end, time: null } }),
      rawDateText: startText ? (endText ? `${startText} - ${endText}` : startText) : dateText || null,
      eventUrl: url ?? (urls.size ? 'about:invalid' : null),
      occurrenceUrl: url,
      noticeText: /^(?:abgesagt|cancelled|canceled|verschoben|postponed|verlegt|relocated|ausverkauft|sold out)\b|\bauf den \d{1,2}\.\d{1,2}\.\d{2,4} verschoben\b/i.test(title) ? title : null,
    });
  }
  const hadRows = state?.hadRows === true || rows.length > 0;
  const emptyEvidence = !gallery && !hadRows && !links.length;
  return {
    state: { hadRows, galleryPosts },
    page: {
      rows, links, emptyEvidence,
      termination: links.length ? null : emptyEvidence ? 'explicit-empty' : 'source-end',
      hydrationMatched: true, scopeProven: true,
      locationIds: [...source.servedLocationIds], evidenceLocator: inventory,
    },
  };
}
