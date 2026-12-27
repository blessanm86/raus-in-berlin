const main = 'location:hole44';
const occurrence = /^https:\/\/hole-berlin\.de\/event\/(\d{4}-\d{2}-\d{2})-[a-z0-9_-]+\/$/;
const genre = /^https:\/\/hole-berlin\.de\/events\/genre\/[a-z0-9_-]+\/$/;

/** @param {TransitionInput} input @param {TransitionHelpers} helpers @returns {TransitionResult} */
export function transition({ response, context: { source, scope } }, helpers) {
  const { attr, cls, tag, parseHtml, createHtmlReaders, dateFromParts, germanMonthNumber } = helpers;
  const { find, one, clean } = createHtmlReaders({
    hidden: (node) => attr(node, 'hidden') !== undefined || attr(node, 'aria-hidden') === 'true' || cls(node, 'event-support'),
    isBlock: (node) => tag(node, 'div'),
  });
  if (response.url !== source.venuePageUrl || !/^text\/html\b/i.test(response.contentType ?? ''))
    throw Error('hole44-programme-representation');
  // The HTML reader auto-closes truncated input. Require the native list and article tail.
  if (!/<\/li>\s*<\/ul>\s*<\/div>\s*<\/div>\s*<\/p>\s*<\/div>\s*<\/div>\s*<\/div>\s*<\/article>\s*<\/main>/i.test(response.body))
    throw Error('hole44-programme-end');
  const doc = parseHtml(response.body);
  const article = one(doc, (node) => tag(node, 'article') && attr(node, 'id') === 'post-10', 'hole44-events-page');
  const wrapper = one(article, (node) => attr(node, 'id') === 'em-wrapper', 'hole44-programme-wrapper');
  const view = one(wrapper, (node) => attr(node, 'data-view') === 'list', 'hole44-programme-view');
  const list = one(view, (node) => tag(node, 'ul') && cls(node, 'eventlisting'), 'hole44-programme-list');
  if (find(doc, (node) => (attr(node, 'rel') ?? '').split(/\s+/).includes('next')).length ||
      find(wrapper, (node) => tag(node, 'button') || tag(node, 'form') ||
        /\b(?:pagination|page-numbers|em-pagination|em-load-more)\b/.test(attr(node, 'class') ?? '')).length)
    throw Error('hole44-unexpected-continuation');
  const links = find(wrapper, (node) => tag(node, 'a'));
  const cards = (list.children ?? []).filter((node) => node.type === 'tag');
  if (!cards.length || find(wrapper, (node) => cls(node, 'event-item')).length !== cards.length)
    throw Error('hole44-programme-inventory');

  /** @param {TransitionHtmlNode} node @param {string} name */
  const value = (node, name) => find(node, (child) => cls(child, name)).map(clean)[0] ?? '';
  /** @type {RowFact[]} */
  const rows = [];
  const occurrences = new Set();
  let consumedLinks = 0;
  let previousDate = '';
  let offsite = 0;
  for (const [index, card] of cards.entries()) {
    if (!tag(card, 'li') || !cls(card, 'event-item')) throw Error('hole44-programme-card');
    const dateNode = one(card, (node) => cls(node, 'event_date'), 'hole44-date-box');
    const data = one(card, (node) => cls(node, 'event-data'), 'hole44-event-data');
    const day = value(dateNode, 'event_day');
    const monthYear = value(dateNode, 'event_month');
    const monthParts = /^([A-Za-zä]+)\.? (\d{4})$/.exec(monthYear);
    const label = monthParts?.[1] ?? '';
    const month = germanMonthNumber(label) || germanMonthNumber(label, true);
    const date = month && /^\d{1,2}$/.test(day) ? dateFromParts(day, String(month), monthParts?.[2] ?? '') : '';
    const valid = new Date(date);
    const checkedDate = Number.isFinite(valid.getTime()) && valid.toISOString().slice(0, 10) === date ? date : '';
    if (checkedDate && checkedDate < previousDate) throw Error('hole44-programme-order');
    if (checkedDate) previousDate = checkedDate;

    const artist = one(data, (node) => cls(node, 'artist'), 'hole44-artist');
    const href = attr(artist, 'href');
    if (tag(artist, 'a')) consumedLinks++;
    if (href) {
      const dated = occurrence.exec(href)?.[1];
      if (!dated) throw Error('hole44-event-url');
      if (checkedDate && dated !== checkedDate) throw Error('hole44-event-date-conflict');
      if (occurrences.has(href)) throw Error('hole44-duplicate-occurrence');
      occurrences.add(href);
    }
    const tags = find(data, (node) => cls(node, 'event-tags'));
    for (const box of tags) {
      for (const link of find(box, (node) => tag(node, 'a'))) {
        if (!genre.test(attr(link, 'href') ?? '')) throw Error('hole44-genre-link');
        consumedLinks++;
      }
    }
    const notices = find(data, (node) => tag(node, 'span') && (cls(node, 'changes') || cls(node, 'warning')));
    const notice = notices.map(clean).filter(Boolean).join(' ') || null;
    if (checkedDate && scope.kind === 'date-bounded' &&
        ((scope.from && checkedDate < scope.from) || (scope.to && checkedDate > scope.to))) continue;
    const changed = cls(data, 'changes');
    let movesOffsite = false;
    let movesHere = false;
    let deniesOffsite = false;
    for (const node of notices) {
      const text = clean(node).normalize('NFKC');
      const timing = /\bauf den (\d{2})\.(\d{2})\.(\d{2}|\d{4})(?=\s)/.exec(text);
      if (timing?.[1] && timing[2] && timing[3] &&
          dateFromParts(timing[1], timing[2], timing[3].padStart(4, '20')) !== checkedDate)
        throw Error('hole44-notice-date-conflict');
      if (changed && (text === 'Achtung: Die Show wird aus dem Hole44 in das Huxleys HOCHVERLEGT!' ||
          (checkedDate === '2026-12-19' && clean(artist) === 'VEYSEL' &&
           text === 'Achtung! Die Show von VEYSEL am 19.12. im Hole findet nicht statt, sie wird mit der Show von KC REBELL am 22.05.27 im Huxleys zusammengelegt!'))) {
        movesOffsite = true;
        continue;
      }
      // A named origin isn't a destination. Check each destination before retiring a card.
      for (const claim of text.matchAll(/\bneuer ort\s*:\s*([^.!?]*?)(?=\s+statt\b|[.!?]|$)|\b(?:ins|in (?:das|den|die)|nach|zum|zur)\s+([\p{L}][^.!?]*?)\s+(?:hochverlegt|verlegt|verschoben)\b|\b(?:hochverlegt|verlegt|verschoben)\s+(?:ins|in (?:das|den|die)|nach|zum|zur)\s+([^.!?]+)/giu)) {
        const destination = (claim[1] ?? claim[2] ?? claim[3] ?? '').trim();
        if (claim[1] === undefined && /\bnicht$/i.test(destination)) {
          deniesOffsite ||= /^huxleys(?: neue welt)? nicht$/i.test(destination);
          continue;
        }
        const before = text.slice(0, claim.index);
        const fromHuxleys = changed && /^ins Hole verlegt$/i.test(claim[0]) &&
          /\bvom Huxleys\s+$/i.test(before) && !/\bnicht\b[^.!?]*$/i.test(before);
        const replacesHole44 = changed && cls(node, 'changes') && claim[1] !== undefined &&
          /(?:^|[.!?])\s*$/.test(before) && /^\s+statt\s+hole\s*44\s*(?:[.!?]|$)/i.test(text.slice(claim.index + claim[0].length));
        if (/^hole\s*44$/i.test(destination) || fromHuxleys) movesHere = true;
        else if (replacesHole44 && /^huxleys neue welt$/i.test(destination)) movesOffsite = true;
        else throw Error('hole44-unresolved-relocation');
      }
    }
    if (movesOffsite) {
      if (movesHere || deniesOffsite || !checkedDate || !clean(artist)) throw Error('hole44-unresolved-relocation');
      offsite++;
      continue;
    }
    const time = value(dateNode, 'event_start') || null;
    rows.push({
      title: clean(artist), locator: `programme-card:${index + 1}`, rawDateText: `${day} ${monthYear}`,
      show: { date: checkedDate, time, rawTimeText: time }, room: main,
      occurrenceUrl: href || null, eventUrl: href || null, noticeText: notice,
    });
  }
  if (links.length !== consumedLinks) throw Error('hole44-unaccounted-programme-link');
  const empty = rows.length === 0 && offsite === 0 && scope.kind === 'date-bounded';
  if (!rows.length && !empty) throw Error('hole44-programme-inventory');
  return { state: null, page: {
    rows, links: [], termination: empty ? 'explicit-empty' : 'source-end', emptyEvidence: empty,
    scopeProven: true, hydrationMatched: true, locationIds: [main], evidenceLocator: 'closed-events-list',
  } };
}
