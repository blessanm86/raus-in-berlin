/** @param {TransitionInput} input @param {TransitionHelpers} helpers @returns {TransitionResult} */
export function transition(input, helpers) {
  const { attr, cls, tag, dateFromParts, parseHtml, createHtmlReaders } = helpers;
  const html = createHtmlReaders({
    hidden: (node) => attr(node, 'hidden') !== undefined || attr(node, 'aria-hidden') === 'true',
    isBlock: (node) => tag(node, 'br'),
  });
  const { body } = input.response;
  const document = parseHtml(body);
  const archive = html.one(
    document,
    (node) => tag(node, 'body') && cls(node, 'category-slaughterhouse'),
    'slaughterhouse-category',
  );
  const main = html.one(
    archive,
    (node) => tag(node, 'main') && attr(node, 'id') === 'main',
    'slaughterhouse-main',
  );
  const cards = html.find(
    main,
    (node) => tag(node, 'article') && cls(node, 'category-slaughterhouse'),
  );
  if (!cards.length || !/<\/main\s*>/i.test(body) || !/<\/html\s*>\s*$/i.test(body)) {
    throw Error('slaughterhouse-inventory');
  }
  if (
    html.find(
      document,
      (node) =>
        (attr(node, 'rel') ?? '').split(/\s+/).includes('next') ||
        (tag(node, 'a') &&
          /^(?:https:\/\/kulturfabrik-moabit\.de)?\/category\/programm\/slaughterhouse\/page\/\d+/.test(
            attr(node, 'href') ?? '',
          )),
    ).length
  )
    throw Error('slaughterhouse-continuation');

  const scope = input.context.scope;
  const room = 'location:slaughterhouse';
  /** @type {RowFact[]} */
  const rows = [];
  let datedInVenue = 0;
  for (const [index, card] of cards.entries()) {
    const fields = html.find(card, (node) => cls(node, 'kufa-event-card'));
    // The category also carries editorial posts. A marked programme row with a
    // broken card, unlike news without event markup, must produce a diagnostic.
    if (fields.length === 0 && !cls(card, 'location-slaughterhouse')) continue;
    /** @param {string} name */
    const field = (name) => {
      if (fields.length !== 1 || !fields[0]) return '';
      const cells = html.find(fields[0], (node) => cls(node, 'kufa-event-cell'));
      const matches = cells.filter(
        (cell) =>
          html.find(cell, (node) => cls(node, 'kufa-event-label') && html.clean(node) === name)
            .length === 1,
      );
      const values =
        matches.length === 1 && matches[0]
          ? html.find(matches[0], (node) => cls(node, 'kufa-event-value'))
          : [];
      return values.length === 1 && values[0] ? html.clean(values[0]) : '';
    };
    const location = field('Ort:');
    // The archive cross-posts events explicitly assigned to other rooms/venues.
    if (location && !/^slaughterhouse(?: moabit)?$/i.test(location)) continue;

    const rawDateText = field('Datum:');
    const slot = /^(?:(So|Mo|Di|Mi|Do|Fr|Sa)\.,?\s*)?(\d{1,2})\.(\d{1,2})\.(\d{4}|\d{2})$/i.exec(
      rawDateText,
    );
    const year = slot?.[4];
    const date =
      slot?.[2] && slot[3] && year
        ? dateFromParts(slot[2], slot[3], year.length === 2 ? `20${year}` : year)
        : '';
    const day = new Date(date);
    const weekday = ['so', 'mo', 'di', 'mi', 'do', 'fr', 'sa'][day.getUTCDay()];
    const valid =
      Number.isFinite(day.getTime()) &&
      day.toISOString().slice(0, 10) === date &&
      (!slot?.[1] || slot[1].toLowerCase() === weekday);
    if (valid) {
      datedInVenue++;
      if (
        scope.kind === 'date-bounded' &&
        ((scope.from && date < scope.from) || (scope.to && date > scope.to))
      )
        continue;
    }

    const headings = html.find(card, (node) => cls(node, 'entry-title'));
    const heading = headings.length === 1 ? headings[0] : undefined;
    const title = heading ? html.clean(heading) : '';
    const links = heading ? html.find(heading, (node) => tag(node, 'a')) : [];
    const href = links[0] ? attr(links[0], 'href') : undefined;
    const rawTimeText = field('Zeit:');
    const clock = '(\\d{1,2})(?:[:.](\\d{2}))?\\s*(?:Uhr|h)?';
    /** @param {RegExpExecArray | null} match */
    const time = (match) =>
      match?.[1] && Number(match[1]) <= 23 && Number(match[2] ?? '0') <= 59
        ? `${match[1].padStart(2, '0')}:${match[2] ?? '00'}`
        : null;
    const parts = rawTimeText.split(/\s+[–—-]\s+|[,;]/);
    /** @param {string} label */
    const labeled = (label) => {
      const prefix = new RegExp(`^(?:${label})\\s*:?\\s*${clock}$`, 'i');
      const suffix = new RegExp(`^${clock}\\s+(?:${label})$`, 'i');
      for (const part of parts) {
        const found = time(prefix.exec(part.trim()) ?? suffix.exec(part.trim()));
        if (found) return found;
      }
      return null;
    };
    const content = html.find(card, (node) => cls(node, 'entry-content'))[0];
    const paragraph = content && html.find(content, (node) => tag(node, 'p'))[0];
    const lead = paragraph ? html.clean(paragraph) : '';
    const doorsLine = new RegExp(`^(?:Doors|Einlass):\\s*${clock}(?=\\s*\\(|$)`, 'i').exec(lead);
    const doors = labeled('Einlass|Doors') ?? time(doorsLine);
    const start =
      labeled('Beginn|Konzert|Start') ??
      time(new RegExp(`^(?:ab\\s+)?${clock}$`, 'i').exec(rawTimeText));
    const end = labeled('Ende');
    const tickets = html
      .find(card, (node) => tag(node, 'a'))
      .flatMap((node) => {
        const url = attr(node, 'href');
        return url &&
          /^https:\/\//i.test(url) &&
          (/^(?:tickets?|zum ticketshop|vorverkauf)$/i.test(html.clean(node)) ||
            /^https:\/\/(?:www\.)?tixforgigs\.com\/[a-z-]+\/Event\/\d+\//i.test(url))
          ? [url]
          : [];
      });

    const id = attr(card, 'id');
    rows.push({
      nativeId: id && /^post-\d+$/.test(id) ? id : null,
      locator: id || `article:${index + 1}`,
      title,
      // A malformed date must reach the host's typed row-drop, not masquerade as an undated notice.
      show: { date: valid ? date : '', time: start, rawTimeText: rawTimeText || null },
      rawDateText: rawDateText || null,
      doors: doors
        ? { date, time: doors, rawTimeText: time(doorsLine) === doors ? lead : rawTimeText }
        : null,
      end: end ? { date, time: end, rawTimeText } : null,
      eventUrl: href ?? null,
      room: location ? room : null,
      noticeText: /^(?:abgesagt|cancelled|canceled|verschoben|postponed|verlegt|relocated)\b/i.test(
        title,
      )
        ? title
        : null,
      ticketUrls: tickets,
    });
  }
  if (!datedInVenue && !rows.length) throw Error('slaughterhouse-inventory');
  return {
    state: null,
    page: {
      rows,
      links: [],
      termination: 'source-end',
      emptyEvidence: datedInVenue > 0 && rows.length === 0,
      hydrationMatched: true,
      scopeProven: true,
      locationIds: [room],
      evidenceLocator: '#main/category-slaughterhouse:closed',
    },
  };
}
