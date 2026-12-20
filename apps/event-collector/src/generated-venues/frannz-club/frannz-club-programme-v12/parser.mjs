/** @param {TransitionInput} input @param {TransitionHelpers} helpers @returns {TransitionResult} */
export function transition(input, helpers) {
  const { attr, cls, tag, findNodes } = helpers;
  const { source, scope, referenceTime } = input.context;
  const { body, url, contentType } = input.response;
  if (url !== source.venuePageUrl || !/^text\/html\b/i.test(contentType ?? ''))
    throw Error('frannz-programme-representation');
  // The reader can auto-close truncated markup. Check the publisher's explicit end marker too.
  if (!/<\/article>\s*(?:<!--\s*#post-\d+\s*-->)?\s*<div class="navigation">\s*<div class="next-posts"><\/div>\s*<div class="prev-posts"><\/div>\s*<\/div>\s*<\/main>\s*<!-- #main -->\s*<button id="loadmore">mehr<\/button>/i.test(body))
    throw Error('frannz-programme-end');

  const { find, one, clean } = helpers.createHtmlReaders({
    hidden: (node) => attr(node, 'hidden') !== undefined || attr(node, 'aria-hidden') === 'true',
    isBlock: (node) => tag(node, 'div'),
  });
  const doc = helpers.parseHtml(body);
  const main = one(doc, (n) => tag(n, 'main') && attr(n, 'id') === 'main', 'frannz-main');
  if (find(doc, (n) => (attr(n, 'rel') ?? '').split(/\s+/).includes('next')).length)
    throw Error('frannz-unexpected-continuation');
  const children = (main.children ?? []).filter((n) => n.type === 'tag');
  const cards = children.slice(0, -1);
  const end = children.at(-1);
  if (!end || !cls(end, 'navigation') || !cards.length ||
      findNodes(main, (n) => tag(n, 'article')).length !== cards.length)
    throw Error('frannz-incomplete-inventory');

  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date(referenceTime));
  const year = Number(today.slice(0, 4));
  const weekdays = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
  const club = 'location:frannz-club';
  const lounge = 'location:frannz-club-lounge';
  const ids = new Set();
  /** @type {RowFact[]} */
  const rows = [];
  /** @param {TransitionHtmlNode} node @param {string} name */
  const text = (node, name) => {
    const matches = find(node, (n) => cls(n, name));
    return matches.length === 1 && matches[0] ? clean(matches[0]) : '';
  };

  for (const [index, card] of cards.entries()) {
    const id = attr(card, 'id') ?? '';
    if (!tag(card, 'article') || !cls(card, 'type-events') || !/^post-[1-9]\d*$/.test(id) ||
        ids.has(id) || attr(card, 'data-position') !== String(index + 1))
      throw Error('frannz-event-card');
    ids.add(id);
    const header = one(card, (n) => cls(n, 'entry-header'), 'frannz-event-header');
    const title = text(header, 'event-title');
    const shortDate = text(header, 'daydate');
    const weekday = text(header, 'dayname');
    const parts = /^(\d{2})\.(\d{2})\.$/.exec(shortDate);
    const day = parts?.[1];
    const month = parts?.[2];
    let date = '';
    if (day && month) {
      // Pick the date before checking the weekday; never search ahead for a matching weekday.
      date = `${year}-${month}-${day}`;
      if (date < today) date = `${year + 1}-${month}-${day}`;
      const parsed = new Date(date);
      if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date)
        date = '';
    }
    if (date && scope.kind === 'date-bounded' &&
        ((scope.from && date < scope.from) || (scope.to && date > scope.to))) continue;
    const validDate = date && weekdays[new Date(date).getUTCDay()] === weekday;

    /** @param {string} kind @param {string} label @returns {RowClock | null} */
    const clock = (kind, label) => {
      const items = find(header, (n) => tag(n, 'li') && cls(n, kind));
      const item = items.length === 1 ? items[0] : undefined;
      return item && text(item, 'key') === label
        ? { date, time: text(item, 'value'), rawTimeText: clean(item) }
        : null;
    };
    const subtitle = text(header, 'event-utitle');
    const inbound = /\b(?:in den Frannz|in das Frannz) verlegt\b/i.test(subtitle);
    const outbound = /\s-ins [^-]+ verlegt-$/i.test(title);
    const move = inbound || (outbound && /\bverlegt\b/i.test(subtitle)) ? subtitle : outbound ? title : '';
    const status = /-\s*(abgesagt|verschoben|ausverkauft)\s*-?$/i.exec(title)?.[1];
    const roomField = find(card, (n) => cls(n, 'sidebar-key') && clean(n) === 'Ort:');
    const roomGroup = roomField.length === 1 && find(card, (n) =>
      cls(n, 'sidebar-element-wrap') && (n.children ?? []).some((child) => child === roomField[0]),
    )[0];
    const roomFields = roomGroup ? (roomGroup.children ?? []).filter((n) => n.type === 'tag') : [];
    const roomValue = roomFields[roomFields.findIndex((n) => n === roomField[0]) + 1];
    const roomNames = roomValue && cls(roomValue, 'sidebar-val') ? clean(roomValue).split(/,\s*/) : [];

    rows.push({
      title, locator: `article#${id}`, nativeId: id,
      rawDateText: `${weekday} ${shortDate}`.trim(),
      // An invalid show clock delegates a required-date row drop to the host, even with a notice.
      show: validDate ? clock('event-start', 'Beginn') ?? { date, time: null } : { date: '', time: null },
      doors: validDate ? clock('event-entrance', 'Einlass') : null,
      room: outbound ? null : roomNames.includes('Club') ? club : roomNames.length === 1 && roomNames[0] === 'Lounge' ? lounge : null,
      noticeText: move ? `Verlegt — ${move}` : status ?? null,
    });
  }
  return { state: null, page: {
    rows, links: [], termination: rows.length ? 'source-end' : 'explicit-empty',
    emptyEvidence: !rows.length, hydrationMatched: true, scopeProven: true,
    locationIds: [club, lounge], evidenceLocator: 'closed-programme-main',
  } };
}
