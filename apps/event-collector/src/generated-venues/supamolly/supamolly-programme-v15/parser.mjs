/** @param {TransitionInput} input @param {TransitionHelpers} helpers @returns {TransitionResult} */
export function transition(input, helpers) {
  const {
    response,
    context: { kind, scope, source },
  } = input;
  const { cls, tag, attr, parseHtml, findNodes, dateFromParts, rawNodeText, cleanText } = helpers;
  const layout = 'supamolly-programme-layout';
  const continuation = 'supamolly-unresolved-continuation';
  if (kind !== 'page' || !/^text\/html(?:;|$)/i.test(response.contentType ?? ''))
    throw Error('supamolly-programme-representation');
  const root = parseHtml(response.body);
  const tables = findNodes(root, (node) => tag(node, 'table') && cls(node, 'progtab'));
  const [table] = tables;
  if (!table || tables.length !== 1) throw Error(layout);
  const reveal =
    /(?:^|[\s_-])(?:next|pagination|load[-_ ]?more|reveal|infinite[-_ ]?scroll)(?:$|[\s_-])/i;
  if (
    response.safePaginationHeaders?.link ||
    findNodes(
      root,
      (node) =>
        ['script', 'button', 'form', 'input', 'iframe', 'template'].includes(node.name ?? '') ||
        /(?:^|\s)button(?:\s|$)/i.test(attr(node, 'role') ?? '') ||
        /^refresh$/i.test(attr(node, 'http-equiv') ?? '') ||
        [attr(node, 'class'), attr(node, 'id'), attr(node, 'rel')].some((value) =>
          reveal.test(value ?? ''),
        ) ||
        Object.keys(node.attribs ?? {}).some(
          (key) =>
            /^on[a-z]/i.test(key) ||
            (/^data-/i.test(key) &&
              (reveal.test(key) || /^data-(?:href|url|target|action)$/i.test(key))),
        ),
    ).length
  )
    throw Error(continuation);

  const readers = helpers.createHtmlReaders({
    hidden: (node) =>
      attr(node, 'hidden') !== undefined ||
      attr(node, 'aria-hidden') === 'true' ||
      cls(node, 'progln') ||
      cls(node, 'lin'),
    isBlock: (node) => tag(node, 'div') || tag(node, 'p'),
  });
  const tableRows = findNodes(table, (node) => tag(node, 'tr'));
  const events = tableRows.filter((row) => cls(row, 'event'));
  const eventRows = new Set(events);
  const eventContents = new Set(events.flatMap((row) => findNodes(row, () => true)));
  /** @param {TransitionHtmlNode | undefined} node */
  const classes = (node) =>
    ((node && attr(node, 'class')) || '').trim().split(/\s+/).sort().join(' ');
  // Read the closing signature from the end of the table, never from the first progfo.
  /** @param {TransitionHtmlNode | undefined} row @param {string} signature */
  const cell = (row, signature) => {
    if (!row || eventRows.has(row)) return;
    const cells = (row.children ?? []).filter((node) => node.name);
    const [td] = cells;
    if (
      td &&
      tag(td, 'td') &&
      cells.length === 1 &&
      classes(td) === signature &&
      !(row.children ?? []).some((node) => node.type === 'text' && node.data?.trim())
    )
      return td;
  };
  /** @param {TransitionHtmlNode | undefined} row @param {string} signature @param {string[]} tags */
  const spanned = (row, signature, tags) => {
    const td = cell(row, signature);
    if (!td || attr(td, 'colspan') !== '2' || (attr(td, 'rowspan') ?? '1') !== '1') return;
    const names = findNodes(td, (node) => node !== td && Boolean(node.name)).map(
      (node) => node.name ?? '',
    );
    if (names.every((name) => tags.includes(name)) && tags.every((name) => names.includes(name)))
      return td;
  };
  /** @param {TransitionHtmlNode | undefined} row @param {string} signature @param {string[]} tags */
  const ornament = (row, signature, tags) => {
    const td = spanned(row, signature, tags);
    return td && !cleanText(rawNodeText(td)) ? td : undefined;
  };
  /** @param {TransitionHtmlNode | undefined} row */
  const opener = (row) =>
    classes(row) === 'trkk' && Boolean(ornament(row, 'first progfo', ['div', 'img', 'br']));
  /** @param {TransitionHtmlNode | undefined} row */
  const coffeeOverlay = (row) => {
    if (classes(row) !== 'trkk' || !row) return;
    const td = spanned(row, 'first progfo', ['div', 'img', 'br']);
    if (!td) return;
    const [wrapper, ...wrappers] = td.children?.filter((node) => node.name) ?? [];
    if (!wrapper || wrappers.length || !tag(wrapper, 'div') || classes(wrapper) !== 'progfo') return;
    const parts = wrapper.children?.filter((node) => node.name) ?? [];
    const [banner, frame] = parts.slice(6);
    if (parts.length !== 8 || !banner || !tag(banner, 'img') || classes(banner) !== 'kk progfo' ||
        attr(banner, 'src') !== 'img/prog_kk.png' || !frame || !tag(frame, 'div') || classes(frame) !== 'kk' ||
        !parts.slice(0, 6).every((node, i) => i % 2 ? tag(node, 'br') : tag(node, 'img') && attr(node, 'src') === 'img/px.png')) return;
    const [overlay, ...extra] = frame.children?.filter((node) => node.name) ?? [];
    if (!overlay || extra.length || !tag(overlay, 'div') || classes(overlay) !== 'kktx' ||
        overlay.children?.some((node) => node.type !== 'text') ||
        [row, td, wrapper, frame, overlay, ...parts.slice(0, 7)].some((node) =>
          attr(node, 'hidden') !== undefined || attr(node, 'aria-hidden') !== undefined || attr(node, 'style') !== undefined ||
          attr(node, 'title') !== undefined || attr(node, 'srcset') !== undefined || attr(node, 'usemap') !== undefined ||
          /\d{1,2}[.:]\d{1,2}|\b(?:uhr|abgesagt|verlegt|verschoben|entfällt)\b/i.test(attr(node, 'alt') ?? '')) ||
        cleanText(rawNodeText(row)) !== cleanText(rawNodeText(overlay))) return;
    return overlay;
  };
  /** @param {TransitionHtmlNode | undefined} row @param {string} signature */
  const month = (row, signature) => {
    const td = spanned(row, signature, ['div', 'b', 'span']);
    const name = td && /^([a-zä]+)(?:\s*\d{4})?$/i.exec(cleanText(rawNodeText(td)))?.[1];
    return Boolean(
      name && helpers.germanMonths.some((value) => value.toLowerCase() === name.toLowerCase()),
    );
  };

  const tex = ornament(tableRows.at(-2), 'progfo tex', ['div', 'span']);
  const closingOverlay = coffeeOverlay(tableRows.at(-4));
  const liveOverlays = findNodes(root, (node) => cls(node, 'kktx') && cleanText(rawNodeText(node)) !== '');
  if (liveOverlays.some((node) => node !== closingOverlay)) throw Error(layout);
  const hasExtendedFooter = Boolean(
    (opener(tableRows.at(-4)) || closingOverlay) &&
    ornament(tableRows.at(-3), 'progfo', ['div', 'img']) &&
    tex &&
    ornament(tableRows.at(-1), 'progfo', ['div', 'img']),
  );
  const footerStart = tableRows.length - (hasExtendedFooter ? 4 : 2);
  const terminalMarker = hasExtendedFooter ? tex : cell(tableRows.at(-1), 'progfo tex');
  const footerMarkers = findNodes(root, (node) => cls(node, 'progfo') && cls(node, 'tex'));
  if (
    !cell(tableRows[0], 'progtop') ||
    (liveOverlays.length > 0 && !hasExtendedFooter) ||
    !terminalMarker ||
    footerMarkers.length !== 1 ||
    footerMarkers[0] !== terminalMarker ||
    (!hasExtendedFooter && !cell(tableRows.at(-2), 'first progfo'))
  )
    throw Error(layout);

  if (
    findNodes(
      root,
      (node) =>
        (/^\d{12}$/.test(attr(node, 'id') ?? '') && !eventRows.has(node)) ||
        (!eventContents.has(node) &&
          (['event', 'datum', 'tit', 'uhr', 'evcont', 'flyer_small_frame'].some((marker) =>
            cls(node, marker),
          ) ||
            /[?&]programm=\d{12}(?:&|$)/.test(attr(node, 'href') ?? '') ||
            /(?:^|\/)Event$/i.test(attr(node, 'itemtype') ?? '') ||
            Object.keys(node.attribs ?? {}).some((key) => /^data-events?(?:-|$)/i.test(key)))),
    ).length
  )
    throw Error(layout);
  if (
    tableRows.some((row) => !eventRows.has(row) && findNodes(row, (node) => tag(node, 'a')).length)
  )
    throw Error(continuation);

  /** @type {{date: string, rawDateText: string, time: string|null}[]} */
  const coffee = [];
  if (hasExtendedFooter) {
    const directRows = (table.children ?? []).filter((node) => tag(node, 'tr'));
    const head = cell(tableRows[0], 'progtop');
    const eventIds = events.map((row) => attr(row, 'id') ?? '');
    if (
      directRows.length !== tableRows.length ||
      !head ||
      attr(head, 'colspan') !== '2' ||
      (attr(head, 'rowspan') ?? '1') !== '1' ||
      !month(tableRows[1], 'firstmon mon') ||
      eventIds.some((id) => !/^\d{12}$/.test(id)) ||
      new Set(eventIds).size !== events.length
    )
      throw Error(layout);

    // The identical opener is inert only between two populated month sections.
    let heading = cell(tableRows[1], 'firstmon mon');
    let start = 2;
    let i = 2;
    while (i < footerStart && eventRows.has(tableRows[i] ?? table)) i++;
    if (i === 2) throw Error(layout);
    if (i < footerStart) {
      if (!opener(tableRows[i]) || !month(tableRows[i + 1], 'mon')) throw Error(layout);
      heading = cell(tableRows[i + 1], 'mon');
      i += 2;
      start = i;
      while (i < footerStart && eventRows.has(tableRows[i] ?? table)) i++;
      if (i === start) throw Error(layout);
    }
    if (i !== footerStart) throw Error(layout);

    if (closingOverlay && liveOverlays.length) {
      const [, monthName, year] = heading ? /^([a-zä]+) (\d{4})$/i.exec(readers.clean(heading)) ?? [] : [];
      const number = monthName ? helpers.germanMonthNumber(monthName) : 0;
      if (!year || !number) throw Error(layout);
      const groupMonth = `${year}${String(number).padStart(2, '0')}`;
      if (tableRows.slice(start, footerStart).some((row) => !attr(row, 'id')?.startsWith(groupMonth)))
        throw Error(layout);

      // The heading supplies the year; the graphic corroborates Sundays, not a recurrence to expand.
      const seen = new Set();
      for (const label of readers.clean(closingOverlay).split(' ')) {
        const [, day, monthNumber] = /^(\d{1,2})\.(\d{1,2})\.$/.exec(label) ?? [];
        if (!day || Number(monthNumber) !== number) throw Error(layout);
        const date = dateFromParts(day, String(number), year);
        const parsed = new Date(date);
        if (parsed.getUTCDay() !== 0 || !parsed.toISOString().startsWith(`${date}T`) || seen.has(date))
          throw Error(layout);
        seen.add(date);
        coffee.push({date, rawDateText: label, time: Number(day) <= 7 ? '15:30' : null});
      }
    }
  } else {
    for (const row of tableRows.slice(1, footerStart)) {
      if (!eventRows.has(row) && !cell(row, 'mon') && !cell(row, 'firstmon mon'))
        throw Error(layout);
    }
  }

  /** @type {RowFact[]} */
  const rows = [];
  for (const [index, row] of tableRows.entries()) {
    if (!eventRows.has(row)) continue;
    const id = attr(row, 'id') ?? '';
    const [, year, month, day] = /^(\d{4})(\d{2})(\d{2})\d{4}$/.exec(id) ?? [];
    const rawDateText = readers
      .find(row, (node) => cls(node, 'datum'))
      .map(readers.clean)
      .join(' ');
    const candidate =
      year && month && day && rawDateText === `${day}.${month}.`
        ? dateFromParts(day, month, year)
        : '';
    const parsed = new Date(candidate);
    const date =
      Number.isFinite(parsed.getTime()) && parsed.toISOString().startsWith(`${candidate}T`)
        ? candidate
        : '';
    if (hasExtendedFooter && !date) throw Error(layout);
    if (
      date &&
      scope.kind === 'date-bounded' &&
      ((scope.from && date < scope.from) || (scope.to && date > scope.to))
    )
      continue;

    const titles = readers
      .find(row, (node) => cls(node, 'tit'))
      .map(readers.clean)
      .filter(Boolean);
    const noticeText = [
      ...titles,
      ...readers.find(row, (node) => cls(node, 'beschr')).map(readers.clean),
    ].find((text) =>
      /^(?:abgesagt|verschoben|verlegt|cancelled|canceled|postponed|relocated|ausverkauft|sold out)\b/i.test(
        text,
      ),
    );
    const rawTimeText = readers
      .find(row, (node) => cls(node, 'uhr'))
      .map(readers.clean)
      .join(' ');
    const flyer = readers
      .find(row, (node) => cls(node, 'flyer_small_frame'))
      .flatMap((frame) => readers.find(frame, (node) => tag(node, 'a')));
    const eventUrl = `index.php?programm=${id}`;
    const joinedFlyer = flyer.length === 1 && flyer[0] && attr(flyer[0], 'href') === eventUrl;
    // The new layout cannot claim complete coverage if it loses a required field on an event.
    if (hasExtendedFooter && (!titles.length || (flyer.length > 0 && !joinedFlyer)))
      throw Error(layout);
    rows.push({
      title: titles.join(' / '),
      locator: id ? `table.progtab tr[id="${id}"]` : `table.progtab tr:nth-of-type(${index + 1})`,
      nativeId: date ? id : null,
      rawDateText: rawDateText || null,
      show: { date, time: rawTimeText || null, rawTimeText: rawTimeText || null },
      eventUrl: flyer.length === 0 ? null : joinedFlyer ? eventUrl : 'about:invalid',
      noticeText: noticeText ?? null,
    });
  }
  for (const {date, rawDateText, time} of coffee) {
    if (scope.kind === 'date-bounded' && ((scope.from && date < scope.from) || (scope.to && date > scope.to)))
      continue;
    rows.push({
      title: 'Kaffee & Kuchen',
      locator: 'table.progtab tr.trkk:nth-last-of-type(4) .kktx',
      rawDateText,
      show: {date, time, rawTimeText: time ? '15:30 Uhr' : null},
    });
  }
  if (!events.length) throw Error('supamolly-programme-empty-unproven');
  return {
    state: null,
    page: {
      rows,
      links: [],
      termination: 'source-end',
      emptyEvidence: rows.length === 0,
      hydrationMatched: true,
      scopeProven: true,
      locationIds: [...source.servedLocationIds],
      evidenceLocator: 'table.progtab > programme footer',
    },
  };
}
