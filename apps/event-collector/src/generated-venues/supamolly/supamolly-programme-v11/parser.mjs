/** @param {TransitionInput} input @param {TransitionHelpers} helpers @returns {TransitionResult} */
export function transition(input, helpers) {
  const {
    response,
    context: { kind, scope, source },
  } = input;
  const { cls, tag, attr, parseHtml, findNodes, dateFromParts } = helpers;
  if (kind !== 'page' || !/^text\/html(?:;|$)/i.test(response.contentType ?? ''))
    throw Error('supamolly-programme-representation');
  const root = parseHtml(response.body);
  const tables = findNodes(root, (node) => tag(node, 'table') && cls(node, 'progtab'));
  const [table] = tables;
  if (!table || tables.length !== 1) throw Error('supamolly-programme-layout');
  if (
    response.safePaginationHeaders?.link ||
    findNodes(root, (node) => /(?:^|\s)next(?:\s|$)/i.test(attr(node, 'rel') ?? '')).length
  )
    throw Error('supamolly-unresolved-continuation');

  const readers = helpers.createHtmlReaders({
    hidden: (node) =>
      attr(node, 'hidden') !== undefined ||
      attr(node, 'aria-hidden') === 'true' ||
      cls(node, 'progln') ||
      cls(node, 'lin'),
    isBlock: (node) => tag(node, 'div') || tag(node, 'p'),
  });
  const tableRows = findNodes(table, (node) => tag(node, 'tr'));
  const first = tableRows[0],
    last = tableRows.at(-1);
  if (
    !first ||
    !last ||
    !findNodes(first, (node) => tag(node, 'td') && cls(node, 'progtop')).length ||
    !findNodes(last, (node) => tag(node, 'td') && cls(node, 'progfo')).length ||
    !findNodes(table, (node) => tag(node, 'td') && cls(node, 'progfo') && cls(node, 'tex')).length
  )
    throw Error('supamolly-programme-layout');

  let inventory = 0,
    inFooter = false;
  /** @type {RowFact[]} */
  const rows = [];
  for (const [index, row] of tableRows.entries()) {
    if (!cls(row, 'event')) {
      if (
        findNodes(row, (node) => tag(node, 'a') || tag(node, 'button') || tag(node, 'form')).length
      )
        throw Error('supamolly-unresolved-continuation');
      if (findNodes(row, (node) => tag(node, 'td') && cls(node, 'progfo')).length) inFooter = true;
      else if (
        index !== 0 &&
        (inFooter || !findNodes(row, (node) => tag(node, 'td') && cls(node, 'mon')).length)
      )
        throw Error('supamolly-programme-layout');
      continue;
    }
    if (inFooter) throw Error('supamolly-programme-layout');
    inventory++;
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
    rows.push({
      title: titles.join(' / '),
      locator: id ? `table.progtab tr[id="${id}"]` : `table.progtab tr:nth-of-type(${index + 1})`,
      nativeId: date ? id : null,
      rawDateText: rawDateText || null,
      show: { date, time: rawTimeText || null, rawTimeText: rawTimeText || null },
      eventUrl:
        flyer.length === 0
          ? null
          : flyer.length === 1 && flyer[0] && attr(flyer[0], 'href') === eventUrl
            ? eventUrl
            : 'about:invalid',
      noticeText: noticeText ?? null,
    });
  }
  if (!inventory) throw Error('supamolly-programme-empty-unproven');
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
