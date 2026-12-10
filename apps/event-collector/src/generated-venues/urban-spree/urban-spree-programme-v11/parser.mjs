const host = 'https://www.urbanspree.com';
const programme = 'https://www.urbanspree.com/program/';
const gallery = 'https://www.urbanspree.com/galerie/current-exhibitions/';
const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** @param {string} date */
function validDate(date) {
  const parsed = new Date(date);
  return /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
}

/** @param {string} label */
function visibleDate(label) {
  const match = /^([A-Z][a-z]{2}) (\d{1,2}), (\d{4})$/.exec(label);
  if (!match) return '';
  const month = months.indexOf(match[1] ?? '') + 1;
  const date = `${match[3]}-${String(month).padStart(2, '0')}-${match[2]?.padStart(2, '0')}`;
  return validDate(date) ? date : '';
}

/** @param {string} referenceTime @param {TransitionHelpers} helpers */
function berlinDate(referenceTime, helpers) {
  const instant = Date.parse(referenceTime);
  const tomorrow = new Date(Date.parse(new Date(instant).toISOString().slice(0, 10)) + 86400000).toISOString().slice(0, 10);
  const midnight = helpers.resolveBerlinCivilTime(tomorrow, '00:00').instant;
  return midnight && instant >= Date.parse(midnight) ? tomorrow : new Date(instant).toISOString().slice(0, 10);
}

/** @param {string} href */
function eventUrl(href) {
  if (!href) return null;
  const path = decodeURI(href.replace(/^https:\/\/www\.urbanspree\.com(?=\/)/, '')).replace(/^\//, '');
  if (!/^program\/(?:concerts|events|exhibitions|art-fair|festivals|live-streaming|workshops)\/[\p{L}\p{M}\p{N}_.(),!'’•·–—~/-]+\.html$/u.test(path) ||
      path.split('/').some((part) => !part || part === '.' || part === '..')) {
    throw Error('urban-spree-card-link');
  }
  return `${host}/${encodeURI(path)}`;
}

/** @param {string} title */
function notice(title) {
  return /^(CANCELLED|CANCELED|POSTPONED|ABGESAGT|VERSCHOBEN)(?=\s*[-–—:])/i.exec(title)?.[1] ?? null;
}

/**
 * @typedef {{url: string, prefix: string, date: string, row: RowFact & {[key: string]: TransitionJson}}} Pending
 * @param {TransitionInput} input @param {TransitionHelpers} helpers @returns {TransitionResult}
 */
export function transition(input, helpers) {
  const { attr, cls, tag } = helpers;
  const { find, one, clean } = helpers.createHtmlReaders({
    hidden: (node) => attr(node, 'hidden') !== undefined || attr(node, 'aria-hidden') === 'true',
    isBlock: (node) => tag(node, 'div'),
  });
  const { body, url, contentType } = input.response;
  const { scope, source, kind, referenceTime } = input.context;
  if (!/^text\/html\b/i.test(contentType ?? '') || !/<\/main\s*>/i.test(body) || !/<\/html\s*>\s*$/i.test(body)) {
    throw Error('urban-spree-html-incomplete');
  }
  const today = berlinDate(referenceTime, helpers);
  if (scope.kind !== 'date-bounded' || !scope.from || scope.from < today) throw Error('urban-spree-upcoming-only');
  const from = scope.from;
  const main = one(helpers.parseHtml(body), (n) => tag(n, 'main'), 'urban-spree-main');
  /** @type {{nextPage: number, quiet: number, pending: Pending[]}} */
  const state = input.state === null ? { nextPage: 1, quiet: 0, pending: [] } : JSON.parse(JSON.stringify(input.state));
  /** @type {TransitionPage} */
  const page = { rows: [], links: [], termination: null, emptyEvidence: false, hydrationMatched: true, scopeProven: true, locationIds: [...source.servedLocationIds], evidenceLocator: 'urban-spree-page' };

  if (kind === 'detail') {
    const pending = state.pending.find((item) => item.url === url);
    if (!pending) throw Error('urban-spree-unexpected-detail');
    const title = clean(one(main, (n) => tag(n, 'h1') && cls(n, 'title'), 'urban-spree-detail-title'));
    const dates = one(main, (n) => cls(n, 'ct-dates'), 'urban-spree-detail-dates');
    const date = find(dates, (n) => cls(n, 'infos')).map(clean)[0] ?? '';
    if (!title.startsWith(pending.prefix) || /…$/.test(title) || visibleDate(date) !== pending.date) {
      throw Error('urban-spree-detail-mismatch');
    }
    page.evidenceLocator = 'detail-title-and-date';
    page.rows.push({ ...pending.row, title, noticeText: notice(title), locator: 'detail-title-and-date', detailUrl: url });
    return { state, page };
  }

  const isGallery = url === gallery;
  const number = state.nextPage;
  const expected = number === 1 ? programme : `${programme}?page=${number}`;
  if (!isGallery && url !== expected) throw Error('urban-spree-page-identity');
  const section = isGallery
    ? one(main, (n) => attr(n, 'id') === 'upcoming-events', 'urban-spree-gallery-section')
    : one(main, (n) => attr(n, 'id') === 'pdopage', 'urban-spree-programme-section');
  if (isGallery) {
    one(main, (n) => tag(n, 'h2') && clean(n) === 'All exhibitions', 'urban-spree-gallery-heading');
  }
  const list = one(section, (n) => attr(n, 'id') === 'output', 'urban-spree-card-list');
  const cards = find(list, (n) => cls(n, 'card'));
  const slots = (list.children ?? []).filter((n) => n.name !== undefined);
  // Every published slot must be accounted for, including anchors with missing hrefs.
  if (!cards.length || slots.length !== cards.length || cards.some((n, i) => !tag(n, 'a') ||
    attr(n, 'data-slidertype') !== (isGallery ? 'slider-type01' : 'slider-typegrid') ||
    (isGallery ? slots[i] !== n : !(slots[i]?.children ?? []).includes(n)))) {
    throw Error('urban-spree-card-layout');
  }

  let mayContainUpcoming = false;
  for (const [index, card] of cards.entries()) {
    const titles = find(card, (n) => cls(n, 'title'));
    const title = titles.length === 1 && titles[0] ? clean(titles[0]) : '';
    const labels = find(card, (n) => cls(n, 'infos')).map(clean);
    const [startText = '', timeOrEnd = ''] = labels;
    const rawStart = attr(card, 'data-datestart')?.trim() ?? '';
    const rawEnd = attr(card, 'data-dateend')?.trim() ?? '';
    const listedStart = visibleDate(startText);
    const listedEnd = visibleDate(timeOrEnd);
    const start = listedStart && (!rawStart || rawStart.slice(0, 10) === listedStart) ? listedStart : '';
    const isRange = Boolean(rawEnd || listedEnd || cls(card, 'exhibition') || attr(card, 'data-chunk') === 'swipperTplCard_exhibit');
    const end = listedEnd && (!rawEnd || rawEnd === listedEnd) && listedEnd >= start ? listedEnd : '';
    if (!start || (isRange && !end) || start >= today || end >= today) mayContainUpcoming = true;
    if (start && start < from && (!isRange || (end && end < from))) continue;
    if (start && scope.to && start > scope.to) continue;

    const official = eventUrl(attr(card, 'href')?.trim() ?? '');
    if (isGallery && official && !official.startsWith(`${programme}exhibitions/`)) throw Error('urban-spree-gallery-card');
    // A malformed range cannot support an ongoing occurrence or an all-past page.
    const effective = isRange && !end ? '' : (end && start && start < from ? from : start);
    const time = isRange ? null : timeOrEnd || null;
    /** @type {Pending['row']} */
    const row = {
      title, locator: `card:${index + 1}`, rawDateText: isRange ? `${startText} – ${timeOrEnd}` : startText || null,
      show: { date: effective, time, rawTimeText: time }, end: end ? { date: end, time: null } : null,
      eventUrl: official, occurrenceUrl: official, noticeText: notice(title),
    };
    if (effective && /…$/.test(title)) {
      if (!official) {
        page.rows.push({ ...row, title: '' });
        continue;
      }
      const existing = state.pending.find((item) => item.url === official);
      if (existing) {
        const seen = { ...existing.row, locator: row.locator };
        if (JSON.stringify(seen) !== JSON.stringify(row)) throw Error('urban-spree-conflicting-detail');
      } else {
        state.pending.push({ url: official, prefix: title.slice(0, -1).trimEnd(), date: start, row });
        page.links.push({ url: official, kind: 'detail', reason: 'truncated-title', representation: 'html' });
      }
    } else {
      page.rows.push(row);
    }
  }

  if (isGallery) {
    page.evidenceLocator = 'current-exhibitions-cards';
    page.termination = 'source-end';
    page.emptyEvidence = !mayContainUpcoming;
    return { state, page };
  }

  const pager = one(section, (n) => tag(n, 'ul') && cls(n, 'pagination'), 'urban-spree-pagination');
  const current = one(pager, (n) => cls(n, 'page-item') && cls(n, 'active'), 'urban-spree-active-page');
  if (clean(current) !== String(number)) throw Error('urban-spree-page-number');
  state.quiet = mayContainUpcoming ? 0 : state.quiet + 1;
  page.evidenceLocator = `programme-page:${number}`;
  if (state.quiet === 2) {
    page.evidenceLocator += ':two-all-past-pages';
    page.termination = 'source-end';
    page.emptyEvidence = true;
  } else {
    if (number === 10) throw Error('parse-urban-spree-no-quiet-tail-within-ten-pages');
    const next = one(pager, (n) => tag(n, 'a') && clean(n) === '»', 'urban-spree-next-page');
    const nextPath = `program/?page=${number + 1}`;
    const href = attr(next, 'href');
    if (href !== nextPath && href !== `/${nextPath}` && href !== `${host}/${nextPath}`) {
      throw Error('urban-spree-next-page-identity');
    }
    state.nextPage++;
    page.links.unshift({ url: `${programme}?page=${number + 1}`, kind: 'page', reason: null, representation: 'html' });
  }
  return { state, page };
}
