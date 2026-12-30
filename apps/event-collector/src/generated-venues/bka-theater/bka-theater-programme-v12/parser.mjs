/** @param {TransitionInput} input @param {TransitionHelpers} helpers @returns {TransitionResult} */
export function transition(input, helpers) {
  const { attr, cls, tag, findNodes: find, parseHtml, rawNodeText, cleanText } = helpers;
  const { body, contentType } = input.response;
  const document = parseHtml(body);
  const [main] = find(document, (node) => tag(node, 'main'));
  const [menu] = find(document, (node) => cls(node, 'bka-spielplan-menue-monate'));
  if (!/^text\/html\b/i.test(contentType ?? '') || !main || !menu ||
      !/<\/main>\s*(?:<!-- footer start -->\s*)?<footer\b/i.test(body) ||
      find(document, (node) => attr(node, 'rel')?.split(/\s+/).includes('next') === true).length)
    throw Error('bka-programme-layout');

  const months = find(menu, (node) => tag(node, 'a')).map((node) => attr(node, 'href'));
  const sections = find(main, (node) => tag(node, 'section') && cls(node, 'bka-spielplan-section'));
  if (!months.length || months.length !== sections.length || new Set(months).size !== months.length ||
      sections.some((node) => {
        const id = attr(node, 'id') ?? '';
        return !/^month\d{4}(?:0[1-9]|1[0-2])$/.test(id) || !months.includes(`#${id}`);
      }) || new Set(sections.map((node) => attr(node, 'id'))).size !== sections.length)
    throw Error('bka-programme-month-closure');

  // The schema is a preview, never the inventory. Its ticket URL and wall clock must match the card.
  /** @type {Map<string, { name: string; starts: string; street: string }[]>} */
  const structured = new Map();
  for (const script of find(document, (node) => tag(node, 'script') && attr(node, 'type') === 'application/ld+json')) {
    try {
      const entries = JSON.parse(rawNodeText(script));
      if (!Array.isArray(entries)) continue;
      for (const event of entries) {
        const ticket = event?.offers?.url;
        const { name, startDate: starts } = event ?? {};
        const street = event?.location?.address?.streetAddress;
        if (event?.['@type'] !== 'Event' || typeof ticket !== 'string' || typeof name !== 'string' ||
            typeof starts !== 'string' || typeof street !== 'string') continue;
        structured.set(ticket, [...(structured.get(ticket) ?? []), { name, starts, street }]);
      }
    } catch {
      // Unusable optional metadata does not erase published cards.
    }
  }

  /** @param {TransitionHtmlNode | undefined} node */
  const text = (node) => node ? cleanText(rawNodeText(node)) : '';
  const { scope } = input.context;
  /** @type {RowFact[]} */
  const rows = [];
  const ids = new Set();
  let total = 0;
  for (const section of sections) {
    const month = attr(section, 'id');
    const cards = find(section, (node) => cls(node, 'bka-spielplan-row'));
    if (!cards.length) throw Error('bka-programme-empty-month');
    total += cards.length;
    for (const card of cards) {
      // The enclosing section and the performance date still have to agree.
      const cardMonth = attr(card, 'data-month');
      if ((cardMonth !== undefined && cardMonth !== month) || !cls(card, 'event-wrapper'))
        throw Error('bka-programme-card-layout');
      if (cls(card, 'bka-spielfrei')) continue;
      const id = attr(card, 'data-tid');
      if (!id || !/^\d+$/.test(id) || ids.has(id)) throw Error('bka-programme-card-identity');
      ids.add(id);
      const [dateNode] = find(card, (node) => cls(node, 'event-date'));
      const rawDate = dateNode ? (attr(dateNode, 'data-eventdate') ?? '') : '';
      const candidateDate = /^\d{8}$/.test(rawDate) && `month${rawDate.slice(0, 6)}` === month
        ? `${rawDate.slice(0, 4)}-${rawDate.slice(4, 6)}-${rawDate.slice(6)}` : '';
      const instant = new Date(candidateDate);
      const date = Number.isFinite(instant.getTime()) && instant.toISOString().slice(0, 10) === candidateDate
        ? candidateDate : '';
      if (date && scope.kind === 'date-bounded' &&
          ((scope.from && date < scope.from) || (scope.to && date > scope.to))) continue;

      const [heading] = find(card, (node) => cls(node, 'event-title'));
      // Platypus cards put the play name in a separate description below the company title.
      const description = text(find(card, (node) => cls(node, 'description'))[0]);
      const cardTitle = heading ? find(heading, (node) => tag(node, 'h2') || tag(node, 'h3')).map(text).filter(Boolean).join(' ') : '';
      const [dateColumn] = find(card, (node) => cls(node, 'bka-spielplan-zeit'));
      const clock = dateColumn ? text(find(dateColumn, (node) => cls(node, 'event-time') || cls(node, 'h6'))[0]) : '';
      const time = /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(clock) ? clock : null;
      const [ticketButton] = find(card, (node) => tag(node, 'a') && cls(node, 'bka-spielplan-btn') &&
        find(node, (child) => cls(child, 'bka-ticket')).length > 0);
      const ticket = ticketButton && attr(ticketButton, 'href');
      const matches = (ticket ? structured.get(ticket) ?? [] : []).filter(({ starts }) =>
        time && starts.slice(0, 16) === `${date}T${time}`);
      const metadata = matches.length === 1 ? matches[0] : null;
      const path = heading && attr(heading, 'href');
      // The programme slug is optional; the published link must still identify this performance.
      const linkedTid = path && /^\/prg\/\d+\?tid=(\d+)(?:&prg=[a-zA-Z0-9-]+)?$/.exec(path)?.[1];
      const change = find(card, (node) => tag(node, 'span') || tag(node, 'strong') || tag(node, 'p'))
        .map(text).find((value) => /^(?:fällt(?: leider)? aus|abgesagt|verschoben|verlegt)\b/i.test(value));
      const soldOut = ticketButton && find(ticketButton, (node) => cls(node, 'bka-ticket-rot')).length
        ? cleanText(attr(ticketButton, 'title') ?? '') : '';
      const otherAddress = metadata && cleanText(metadata.street) !== 'Mehringdamm 34';
      if (otherAddress || /^verlegt\b/i.test(change ?? ''))
        throw Error(`bka-programme-unregistered-location:${id}`);

      rows.push({
        nativeId: id,
        locator: `data-tid:${id}`,
        title: (metadata && !otherAddress && cleanText(metadata.name)) ||
          [cardTitle, cardTitle && description.startsWith('Stück:') ? description : ''].filter(Boolean).join(' · '),
        show: { date, time, rawTimeText: time },
        rawDateText: text(dateNode) || null,
        eventUrl: path ? (linkedTid === id ? path : 'invalid:') : null,
        room: 'location:bka-theater',
        noticeText: change || soldOut || null,
        ticketUrls: ticket ? [ticket] : [],
      });
    }
  }
  if (find(main, (node) => cls(node, 'event-wrapper')).length !== total)
    throw Error('bka-programme-unaccounted-cards');

  return {
    state: null,
    page: {
      rows,
      links: [],
      termination: rows.length ? 'source-end' : 'explicit-empty',
      emptyEvidence: rows.length === 0,
      hydrationMatched: true,
      scopeProven: true,
      locationIds: ['location:bka-theater'],
      evidenceLocator: '.bka-spielplan-section',
    },
  };
}
