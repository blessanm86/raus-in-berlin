const main = 'location:metropol';
const eventLink = /^https:\/\/metropol-berlin\.de\/event\/\d{4}-\d{2}-\d{2}-[a-z0-9-]+\/$/;
const civilClock = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

/** @param {TransitionInput} input @param {TransitionHelpers} helpers @returns {TransitionResult} */
export function transition({ context, response, state }, helpers) {
  const { attr, cls, tag, parseHtml, createHtmlReaders } = helpers;
  const { find, one, clean } = createHtmlReaders({
    hidden: (node) => attr(node, 'hidden') !== undefined || attr(node, 'aria-hidden') === 'true',
    isBlock: (node) => tag(node, 'p') || tag(node, 'div'),
  });
  const doc = parseHtml(response.body);
  /** @param {TransitionHtmlNode} scope @param {string} name */
  const select = (scope, name) => find(scope, (node) => cls(node, name));
  /** @param {TransitionHtmlNode} scope @param {string} name @param {string} code */
  const required = (scope, name, code) => one(scope, (node) => cls(node, name), code);
  /** @param {TransitionHtmlNode} node */
  const timestamp = (node) => {
    const value = attr(node, 'datetime') ?? '';
    const date = value.slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}(?:T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d\+0[12]:00)?$/.test(value))
      throw Error('metropol-invalid-date');
    const utc = new Date(date);
    if (!Number.isFinite(utc.getTime()) || utc.toISOString().slice(0, 10) !== date)
      throw Error('metropol-invalid-date');
    return { value, date };
  };
  /** @type {TransitionPage} */
  const page = {
    rows: [], links: [], termination: null, emptyEvidence: false, hydrationMatched: true,
    scopeProven: true, locationIds: [main], evidenceLocator: 'programme-months-end',
  };

  if (context.kind === 'detail') {
    const expected = Array.isArray(state) ? state.find((item) => Array.isArray(item) && item[0] === response.url) : null;
    const [, title, expectedDate, badge, ticket] = Array.isArray(expected) ? expected : [];
    if (typeof title !== 'string' || typeof expectedDate !== 'string' || typeof badge !== 'string')
      throw Error('metropol-unjoined-detail');
    const hero = required(doc, 'ehero', 'metropol-missing-detail');
    const { value, date } = timestamp(required(hero, 'ehero__date', 'metropol-missing-date'));
    if (value !== expectedDate || clean(required(hero, 'ehero__title', 'metropol-missing-title')) !== title ||
        clean(required(hero, 'ehero__badge', 'metropol-missing-badge')) !== badge)
      throw Error('metropol-detail-conflict');
    const notice = clean(one(required(doc, 'notice', 'metropol-missing-notice'), (node) => tag(node, 'p'), 'metropol-missing-notice'));
    /** @type {string | null} */
    let room = main;
    if (badge === 'Verlegt') {
      // This is positively offsite, not a missing room. Keep it in source evidence,
      // outside the Metropol provider's promotable location scope.
      if (notice === 'Verlegt Die Show wird aus dem Metropol in das Huxleys Verlegt!') room = null;
      else if (notice !== 'Verlegt Die Show wird vom Columbia Theater ins Metropol verlegt. Gekaufte Tickets behalten ihre Gültigkeit.')
        throw Error('metropol-unresolved-move');
    } else {
      const target = /\bauf den (\d{2})\.(\d{2})\.(\d{4}|\d{2}) verschoben\b/.exec(notice);
      if (!target?.[1] || !target[2] || !target[3] ||
          helpers.dateFromParts(target[1], target[2], target[3].padStart(4, '20')) !== date)
        throw Error('metropol-unresolved-postponement');
    }
    /** @param {string} label */
    const clock = (label) => {
      const entry = find(hero, (node) => tag(node, 'dt') && clean(node) === label)[0];
      const group = entry && find(hero, (node) => tag(node, 'div') && (node.children ?? []).includes(entry))[0];
      const dd = group && find(group, (node) => tag(node, 'dd'))[0];
      const time = dd && clean(dd);
      return time && civilClock.test(time) ? time : null;
    };
    const time = clock('Beginn');
    const doors = clock('Einlass');
    if (time && value.slice(11, 16) !== time) throw Error('metropol-detail-clock-conflict');
    page.rows.push({
      title, locator: 'event-notice-and-header', rawDateText: value, room, noticeText: notice,
      show: { date, time, rawTimeText: time }, doors: doors ? { date, time: doors, rawTimeText: doors } : null,
      occurrenceUrl: response.url, detailUrl: response.url, ticketUrls: typeof ticket === 'string' ? [ticket] : [],
    });
    return { state, page };
  }

  const programme = one(doc, (node) => attr(node, 'data-programm') !== undefined, 'metropol-missing-programme');
  const lists = select(programme, 'evlist');
  const last = (programme.children ?? []).filter((node) => node.type === 'tag').at(-1);
  if (!last || attr(last, 'data-none') === undefined || !lists.length ||
      find(programme, (node) => attr(node, 'data-month') !== undefined).length !== lists.length ||
      find(doc, (node) => (attr(node, 'rel') ?? '').split(/\s+/).includes('next')).length ||
      select(programme, 'pagination').length)
    throw Error('metropol-programme-not-closed');
  const cards = lists.flatMap((list) => (list.children ?? []).filter((node) => node.type === 'tag'));
  if (!cards.length || select(programme, 'ev').length !== cards.length)
    throw Error('metropol-incomplete-inventory');
  /** @type {TransitionJson[]} */
  const details = [];
  for (const [index, card] of cards.entries()) {
    if (!tag(card, 'li') || !cls(card, 'ev')) throw Error('metropol-unrecognized-row');
    const heading = required(card, 'ev__title', 'metropol-missing-title');
    const anchor = select(heading, 'ev__link')[0];
    const title = clean(anchor ?? heading);
    if (!title) throw Error('metropol-missing-title');
    const { value, date } = timestamp(required(card, 'ev__date', 'metropol-missing-date'));
    const link = anchor && attr(anchor, 'href');
    if (link && !eventLink.test(link)) throw Error('metropol-unrecognized-event-link');
    const show = select(card, 'ev__time')[0];
    const rawTime = show ? clean(show) : null;
    const time = rawTime && civilClock.test(rawTime) ? rawTime : null;
    if (time && value.slice(11, 16) !== time) throw Error('metropol-listing-clock-conflict');
    const ticketNode = find(card, (node) => tag(node, 'a') && cls(node, 'ev__tix'))[0];
    const ticket = ticketNode && attr(ticketNode, 'href');
    const ticketUrl = ticket && /^https?:\/\/[^\s/@]+(?:[/?#]|$)/.test(ticket) ? ticket : null;
    const notice = select(card, 'ev__badge')[0];
    const badge = notice ? clean(notice) : null;
    const needsDetail = cls(card, 'is-moved') || cls(card, 'is-postponed') || badge === 'Verlegt' || badge === 'Verschoben';
    const { scope } = context;
    if (scope.kind === 'date-bounded' && ((scope.from && date < scope.from) || (scope.to && date > scope.to))) continue;
    if (needsDetail) {
      if (!link || (badge !== 'Verlegt' && badge !== 'Verschoben')) throw Error('metropol-unresolved-change');
      details.push([link, title, value, badge, ticketUrl]);
      page.links.push({ url: link, kind: 'detail', representation: 'html', reason: 'ambiguous-change' });
    } else {
      page.rows.push({
        title, locator: `programme-row:${index + 1}`, rawDateText: value, room: main,
        show: { date, time, rawTimeText: time }, noticeText: badge || null,
        eventUrl: link || response.url, occurrenceUrl: link || null, ticketUrls: ticketUrl ? [ticketUrl] : [],
      });
    }
  }
  page.emptyEvidence = !page.rows.length && !page.links.length;
  page.termination = page.emptyEvidence ? 'explicit-empty' : 'source-end';
  return { state: details, page };
}
