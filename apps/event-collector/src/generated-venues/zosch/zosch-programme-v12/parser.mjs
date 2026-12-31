const listing = '#eventAccordion';
const weekdays = ['So.', 'Mo.', 'Di.', 'Mi.', 'Do.', 'Fr.', 'Sa.'];

/** @param {TransitionInput} input @param {TransitionHelpers} helpers @returns {TransitionResult} */
export function transition({ response, context: { source, scope } }, helpers) {
  const { attr, cls, tag, parseHtml, createHtmlReaders } = helpers;
  const { find, one, clean } = createHtmlReaders({
    hidden: (node) => tag(node, 'script') || tag(node, 'style'),
    isBlock: (node) => tag(node, 'br') || tag(node, 'p'),
  });
  const { url, body, contentType } = response;
  if (url !== source.entryUrls[0] || !/^text\/html\b/i.test(contentType ?? '') ||
      !/<\/html\s*>\s*$/i.test(body)) throw Error('zosch-programme-response');
  const doc = parseHtml(body);
  const inventory = one(doc, (node) => attr(node, 'id') === 'eventAccordion' &&
    cls(node, 'eventContainer'), 'zosch-programme-missing');
  if (/\brel\s*=\s*["']?next\b/i.test(response.safePaginationHeaders?.link ?? '') ||
      find(doc, (node) => (attr(node, 'rel') ?? '').split(/\s+/).includes('next') ||
        cls(node, 'pagination') || cls(node, 'load-more')).length)
    throw Error('zosch-programme-continuation');
  const cards = (inventory.children ?? []).filter((node) => node.type === 'tag');
  if (!cards.length || find(doc, (node) => cls(node, 'event') && cls(node, 'accordion-item')).length !== cards.length ||
      cards.some((node) => !cls(node, 'event') || !cls(node, 'accordion-item')))
    throw Error('zosch-programme-inventory');

  const ids = new Set();
  /** @type {RowFact[]} */
  const rows = [];
  for (const card of cards) {
    const header = one(card, (node) => cls(node, 'subHeader'), 'zosch-card-header');
    const panel = one(card, (node) => cls(node, 'eventContent'), 'zosch-card-panel');
    const id = attr(panel, 'id') ?? '';
    if (!/^e\d{8}$/.test(id) || ids.has(id) || attr(header, 'data-bs-target') !== `#${id}` ||
        attr(header, 'aria-controls') !== id || attr(panel, 'data-bs-parent') !== listing)
      throw Error('zosch-card-identity');
    ids.add(id);

    const [weekday = '', day = '', rawTime = ''] = (header.children ?? [])
      .filter((node) => tag(node, 'span')).map(clean);
    const parts = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(day);
    const date = parts ? `${parts[3]}-${parts[2]}-${parts[1]}` : '';
    const parsed = new Date(date);
    const validDate = date && `e${date.replace(/-/g, '')}` === id &&
      Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date &&
      weekdays[parsed.getUTCDay()] === weekday;

    const [titleNode, extraTitle] = find(card, (node) => cls(node, 'title'));
    const title = titleNode && !extraTitle ? clean(titleNode) : '';
    const [anchor, extraAnchor] = titleNode ? find(titleNode, (node) => tag(node, 'a')) : [];
    // The dated programme announcement is not evidence of a performance or of empty scope.
    if (title === 'Programm pausiert' && !anchor)
      throw Error('zosch-programme-pause-unproven');
    if (validDate && scope.kind === 'date-bounded' &&
        ((scope.from && date < scope.from) || (scope.to && date > scope.to)))
      continue;
    const href = anchor && attr(anchor, 'href');
    const eventUrl = anchor
      ? !extraAnchor && href && /^(?:\/(?![\\/])|https?:\/\/)[^\s\\]+$/i.test(href) ? href : 'about:invalid'
      : null;
    const value = /^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?(?= Uhr$)/.exec(rawTime)?.[0];
    const notes = find(panel, (node) => cls(node, 'subtitle') || cls(node, 'text')).map(clean).filter(Boolean);
    const noticeText = find(card, (node) => cls(node, 'status') || cls(node, 'notice')).map(clean).filter(Boolean).join(' ');
    const [room, extraRoom] = find(card, (node) => cls(node, 'room') || cls(node, 'location'));
    const moved = /\b(?:verlegt|relocated)\b/i.test([title, noticeText, ...notes].join(' '));
    const atZosch = room && /^Zosch(?:-Berlin)?$/i.test(clean(room));
    if (moved || extraRoom || (room && cls(room, 'location') && !atZosch))
      throw Error(`zosch-unresolved-location:${id}`);
    rows.push({
      locator: `#${id}`,
      nativeId: id,
      title,
      eventUrl,
      show: { date: validDate ? date : '', time: value ?? null, rawTimeText: rawTime || null },
      rawDateText: [weekday, day].filter(Boolean).join(' ') || null,
      room: atZosch ? 'location:zosch' : null,
      noticeText: noticeText || null,
    });
  }
  return { state: null, page: {
    rows, links: [], termination: rows.length ? 'source-end' : 'explicit-empty',
    emptyEvidence: !rows.length, scopeProven: true, hydrationMatched: true,
    locationIds: [...source.servedLocationIds], evidenceLocator: listing,
  } };
}
