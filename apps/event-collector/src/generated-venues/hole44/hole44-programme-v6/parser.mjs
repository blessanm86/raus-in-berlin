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
    if (notices.length > 1) throw Error('hole44-conflicting-notices');
    const notice = notices[0] ? clean(notices[0]) : null;
    if (checkedDate && scope.kind === 'date-bounded' &&
        ((scope.from && checkedDate < scope.from) || (scope.to && checkedDate > scope.to))) continue;
    if (cls(data, 'changes')) {
      // These notices explicitly retire this booking at HOLE44. Keep the source card
      // in capture evidence rather than inventing a HOLE44 or a Huxleys performance.
      if (/^Achtung: Die Show wird aus dem Hole44 in das Huxleys HOCHVERLEGT!$/.test(notice ?? '') ||
          (notice === 'Achtung! Die Show von VEYSEL am 19.12. im Hole findet nicht statt, sie wird mit der Show von KC REBELL am 22.05.27 im Huxleys zusammengelegt!' &&
            checkedDate === '2026-12-19' && clean(artist) === 'VEYSEL')) {
        offsite++;
        continue;
      }
      const timing = /\bauf den (\d{2})\.(\d{2})\.(\d{2}|\d{4})(?=\s)/.exec(notice ?? '');
      if (timing?.[1] && timing[2] && timing[3] &&
          dateFromParts(timing[1], timing[2], timing[3].padStart(4, '20')) !== checkedDate)
        throw Error('hole44-notice-date-conflict');
      if (notice !== 'Achtung! Die Show wird aus dem Huxleys ins Hole44 verschoben. Bereits gekaufte Tickets behalten ihre Gültigkeit.' &&
          !/^(?:Die Show wird vom \d{2}\.\d{2}\.\d{4} auf den \d{2}\.\d{2}\.\d{4} verschoben!|Hinweis: Das Konzert wurde vom Lido ins Hole 44 verlegt! Das Konzert wurde vom \d{2}\.\d{2}\.\d{2} auf den \d{2}\.\d{2}\.\d{2} verschoben! Alle bisher erworbenen Tickets behalten ihre Gültigkeit\.|ACHTUNG VERLEGT! Die Show wird auf den \d{2}\.\d{2}\.\d{4} verlegt\.|VERLEGT! Die Show wird vom \d{2}\.\d{2}\.\d{4} auf den \d{2}\.\d{2}\.\d{4} ins Hole44 verlegt\.)$/.test(notice ?? ''))
        throw Error('hole44-unresolved-change-notice');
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
