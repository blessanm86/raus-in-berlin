/** @param {TransitionInput} input @param {TransitionHelpers} helpers @returns {TransitionResult} */
export function transition(input, helpers) {
  const body = input.response.body;
  const { attr, cls, tag, parseHtml, createHtmlReaders } = helpers;
  const html = createHtmlReaders({
    hidden: (node) => attr(node, 'hidden') !== undefined || attr(node, 'aria-hidden') === 'true',
    isBlock: (node) => tag(node, 'div'),
  });
  const document = parseHtml(body);
  const programme = html.one(document, (node) => attr(node, 'id') === 'em-wrapper', 'mikropol-programme');
  const view = html.one(programme, (node) => attr(node, 'data-view') === 'list-grouped', 'mikropol-view');
  const list = html.one(view, (node) => cls(node, 'em-events-list-grouped'), 'mikropol-months');
  const groups = (list.children ?? []).filter((node) => node.type === 'tag');
  // An HTML parser repairs missing end tags. Require the actual grouped view and wrapper tail.
  if (!groups.length || groups.length % 2 ||
      !/<\/a>\s*<\/div>\s*<\/div>\s*<\/div>\s*<\/div>\s*<\/div>\s*<\/div>\s*<\/article>/.test(body) ||
      html.find(view, (node) => cls(node, 'em-pagination') || cls(node, 'em-search-ajax') || attr(node, 'rel') === 'next').length) {
    throw Error('mikropol-programme-layout');
  }
  const today = new Date(input.context.referenceTime).toLocaleDateString('en-CA', { timeZone: 'Europe/Berlin' });
  const scope = input.context.scope;
  /** @type {RowFact[]} */
  const rows = [];
  let visibleCards = 0;
  for (let i = 0; i < groups.length; i += 2) {
    const heading = groups[i], group = groups[i + 1];
    if (!heading || !group || !tag(heading, 'h2') || !cls(heading, 'event-month') || !cls(group, 'event-list')) {
      throw Error('mikropol-month-layout');
    }
    const monthHeading = /^([A-Za-zÄÖÜäöü]+) (\d{4})$/.exec(html.clean(heading));
    const month = helpers.germanMonthNumber(monthHeading?.[1] ?? '');
    const year = monthHeading?.[2];
    const cards = (group.children ?? []).filter((node) => node.type === 'tag');
    if (!month || !year || !cards.length) throw Error('mikropol-month-layout');
    for (const [index, card] of cards.entries()) {
      if (!tag(card, 'a') || !cls(card, 'event')) throw Error('mikropol-card-layout');
      if (attr(card, 'hidden') !== undefined || attr(card, 'aria-hidden') === 'true') continue;
      visibleCards++;
      const locator = `month:${year}-${String(month).padStart(2, '0')}/event:${index + 1}`;
      /** @param {string} name */
      const selected = (name) => html.find(card, (node) => cls(node, name));
      /** @param {readonly TransitionHtmlNode[]} nodes */
      const singleText = (nodes) => nodes.length === 1 && nodes[0] ? html.clean(nodes[0]) : '';
      const rawDateText = singleText(selected('date'));
      const match = /^(?:\p{L}{2}\.\s+)?(\d{1,2})\.(\d{2})\.(\d{4})$/u.exec(rawDateText);
      const date = match?.[3] === year && Number(match?.[2]) === month
        ? helpers.dateFromParts(match[1] ?? '', match[2] ?? '', year)
        : null;
      const utc = date ? new Date(date) : null;
      // TODO(BLE-429): Replace this fail-closed bridge when the generated host supports row diagnostics.
      if (!date || !utc || !Number.isFinite(utc.getTime()) || utc.toISOString().slice(0, 10) !== date) {
        throw Error('mikropol-required-date');
      }
      if (date < today || (scope.kind === 'date-bounded' &&
          ((scope.from && date < scope.from) || (scope.to && date > scope.to)))) continue;
      const title = singleText(selected('eventname'));
      const href = attr(card, 'href') ?? '';
      if (!title) throw Error('mikropol-required-title');
      if (!/^https:\/\/mikropol-berlin\.de\/event\/[a-z0-9-]+\/$/.test(href)) {
        throw Error('mikropol-required-event-url');
      }
      /** @param {'start'|'doors'} which */
      const clock = (which) => {
        const rawTimeText = singleText(selected(which));
        const label = which === 'start' ? 'Beginn:' : 'Einlass:';
        const time = rawTimeText.startsWith(label) && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(rawTimeText.slice(label.length).trim())
          ? rawTimeText.slice(label.length).trim()
          : null;
        return { date, time, rawTimeText: rawTimeText || null };
      };
      const doors = clock('doors');
      rows.push({
        title, locator, rawDateText, show: clock('start'), doors: doors.time ? doors : null,
        room: 'location:mikropol', occurrenceUrl: href, eventUrl: href,
        noticeText: singleText(selected('canceledsoldout')) || null,
      });
    }
  }
  if (!visibleCards) throw Error('mikropol-programme-layout');
  return { state: null, page: {
    rows, links: [], termination: 'source-end', emptyEvidence: rows.length === 0,
    hydrationMatched: true, scopeProven: true, locationIds: ['location:mikropol'],
    evidenceLocator: 'em-wrapper/list-grouped:closed',
  } };
}
