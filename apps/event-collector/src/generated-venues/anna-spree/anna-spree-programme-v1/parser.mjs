/** @param {TransitionInput} input @param {TransitionHelpers} helpers @returns {TransitionResult} */
export function transition(input, helpers) {
  const { attr, tag, parseHtml, findNodes, rawNodeText, cleanText, dateFromParts } = helpers;
  const doc = parseHtml(input.response.body);
  const [main] = findNodes(doc, (node) => tag(node, 'main') && attr(node, 'id') === 'main-content');
  if (!main) throw Error('anna-spree-programme-missing');

  // Decode the inline Next.js data as JSON strings; never run the page scripts.
  const flight = findNodes(doc, (node) => tag(node, 'script'))
    .flatMap((script) => {
      const chunk = /^self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\);?$/.exec(
        rawNodeText(script),
      );
      return chunk?.[1] ? [/** @type {string} */ (JSON.parse(chunk[1]))] : [];
    })
    .join('');
  const inventories = [...flight.matchAll(/"events":(\[[^\n]*?\]),"allCategories":(\[[^\n]*?\])/g)];
  const [inventory] = inventories;
  if (!inventory?.[1] || !inventory[2] || inventories.length !== 1)
    throw Error('anna-spree-inventory-missing');
  /** @type {unknown} */
  const events = JSON.parse(inventory[1]);
  /** @type {unknown} */
  const categories = JSON.parse(inventory[2]);
  if (!Array.isArray(events) || !events.length || !Array.isArray(categories))
    throw Error('anna-spree-inventory-missing');
  if (
    findNodes(doc, (node) => (attr(node, 'rel') ?? '').split(/\s+/).includes('next')).length ||
    findNodes(main, (node) => tag(node, 'button')).some((node) => {
      const label = cleanText(rawNodeText(node));
      return label !== 'Alle' && !categories.includes(label);
    })
  )
    throw Error('anna-spree-unexpected-continuation');

  const prefix = '/veranstaltungen/';
  const cardUrls = findNodes(
    main,
    (node) => tag(node, 'a') && !!attr(node, 'href')?.startsWith(prefix),
  ).map((node) => attr(node, 'href'));
  const unmatched = new Set(cardUrls);
  if (cardUrls.length !== events.length || unmatched.size !== cardUrls.length)
    throw Error('anna-spree-inventory-mismatch');

  /** @type {RowFact[]} */
  const rows = [];
  const { scope, source } = input.context;
  for (const event of events) {
    const { id, detailsHref, kuenstler, date, time, category, description } = event ?? {};
    if (
      typeof id !== 'string' ||
      !/^c[a-z0-9]+$/.test(id) ||
      detailsHref !== prefix + id ||
      !unmatched.delete(detailsHref)
    )
      throw Error('anna-spree-inventory-mismatch');

    const rawDateText = typeof date === 'string' ? date : '';
    const parts = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(rawDateText);
    const localDate = parts ? dateFromParts(parts[1] ?? '', parts[2] ?? '', parts[3] ?? '') : '';
    const parsed = new Date(localDate);
    const validDate =
      Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === localDate;
    if (
      validDate &&
      scope.kind === 'date-bounded' &&
      ((scope.from && localDate < scope.from) || (scope.to && localDate > scope.to))
    )
      continue;

    const title = typeof kuenstler === 'string' ? cleanText(kuenstler) : '';
    // The site attaches notices as all-caps headline suffixes, including punctuation.
    const noticeText = /\s[-–—]\s+([\p{Lu}][\p{Lu}\p{M}\s!?]+)$/u.exec(title)?.[1];
    const rawTimeText = typeof time === 'string' ? cleanText(time) : '';
    const localTime = /^((?:[01]\d|2[0-3]):[0-5]\d) Uhr$/.exec(rawTimeText)?.[1] ?? null;
    rows.push({
      locator: `events/${id}`,
      kind: 'performance',
      nativeId: id,
      title,
      eventUrl: detailsHref,
      detailUrl: detailsHref,
      rawDateText: rawDateText || null,
      show: validDate
        ? { date: localDate, time: localTime, rawTimeText: rawTimeText || null }
        : null,
      ...(rawTimeText && localTime === null && { unusableShowTime: true }),
      ...(noticeText && { noticeText }),
      ...(typeof category === 'string' &&
        category.trim() && {
          sourceLabels: [{ field: 'category', value: category }],
        }),
      description:
        typeof description === 'string' && description.trim() ? cleanText(description) : null,
    });
  }

  return {
    state: null,
    page: {
      rows,
      links: [],
      locationIds: [...source.servedLocationIds],
      termination: 'source-end',
      emptyEvidence: rows.length === 0,
      hydrationMatched: true,
      scopeProven: true,
      evidenceLocator: '#main-content links + events flight inventory',
    },
  };
}
