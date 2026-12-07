const origin = 'https://www.orwohaus.de';
const programme = 'https://www.orwohaus.de/veranstaltungen/';
const inventory = '#em-events-list-1';
const cancelled = /^(?:abgesagt|fällt\s+aus|faellt\s+aus|cancelled|canceled)$/i;
const cancellationPrefix =
  /^\s*\[?\(?\s*(abgesagt|fällt\s+aus|faellt\s+aus|cancelled|canceled)\s*(?:[\])]|[:!–—-]+)\s*/i;
const cancellationSuffix =
  /\s*(?:\(|\[|[-–—:]\s*|\s+)(abgesagt|fällt\s+aus|faellt\s+aus|cancelled|canceled)\s*[\])!]?\s*$/i;

/** @param {string} label */
function civilDate(label) {
  const [, day, month, year] = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(label) ?? [];
  if (!day || !month || !year) return '';
  const date = `${year}-${month}-${day}`;
  const parsed = new Date(date);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date
    ? date
    : '';
}

/** @param {TransitionInput} input @param {TransitionHelpers} helpers @returns {TransitionResult} */
export function transition(input, helpers) {
  const {
    response,
    context: { kind, scope, source, referenceTime },
  } = input;
  const page =
    response.url === programme
      ? 1
      : Number(
          /^https:\/\/www\.orwohaus\.de\/veranstaltungen\/\?pno=([2-9]|[1-9]\d+)$/.exec(
            response.url,
          )?.[1],
        );
  if (
    kind !== 'page' ||
    !Number.isSafeInteger(page) ||
    !/^text\/html\b/i.test(response.contentType ?? '') ||
    !/<\/html\s*>(?:\s|<!--[\s\S]*?-->)*$/i.test(response.body) ||
    /rel\s*=\s*"?next\b/i.test(response.safePaginationHeaders?.link ?? '')
  ) {
    throw Error('orwohaus-programme-representation');
  }
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(
    Date.parse(referenceTime),
  );
  if (scope.kind !== 'date-bounded' || !scope.from || scope.from < today)
    throw Error('orwohaus-upcoming-scope-required');

  const { attr, cls, tag } = helpers;
  const { find, one, clean } = helpers.createHtmlReaders({
    hidden: () => false,
    isBlock: (n) => tag(n, 'br'),
  });
  const doc = helpers.parseHtml(response.body);
  const list = one(
    doc,
    (n) => attr(n, 'id') === inventory.slice(1) && cls(n, 'em-events-list'),
    'orwohaus-programme-missing',
  );
  const [table, extraTable] = find(list, (n) => tag(n, 'table') && cls(n, 'events-table'));
  const [pager, extraPager] = find(list, (n) => cls(n, 'em-pagination'));
  if (
    extraTable ||
    extraPager ||
    (page > 1 && !pager) ||
    find(list, (n) => cls(n, 'load-more')).length
  )
    throw Error('orwohaus-programme-layout');

  /** @type {TransitionPage['links']} */
  const links = [];
  if (pager) {
    const current = one(pager, (n) => cls(n, 'current'), 'orwohaus-page-number');
    if (clean(current) !== String(page)) throw Error('orwohaus-page-number');
    const [next, extraNext] = find(pager, (n) => cls(n, 'next') || attr(n, 'rel') === 'next');
    const forward = find(pager, (n) => tag(n, 'a') && Number(clean(n)) > page);
    if (extraNext || (!next && forward.length)) throw Error('orwohaus-next-page');
    if (next) {
      const query = `?pno=${page + 1}`;
      const href = attr(next, 'href');
      if (!tag(next, 'a') || (href !== `/veranstaltungen/${query}` && href !== programme + query))
        throw Error('orwohaus-next-page');
      links.push({ url: programme + query, kind: 'page', representation: 'html', reason: null });
    }
  }

  const explicitEmpty =
    !table && !pager && /^(?:Keine Veranstaltungen(?: gefunden)?|No Events)\.?$/i.test(clean(list));
  const cards = table
    ? find(
        one(table, (n) => tag(n, 'tbody'), 'orwohaus-programme-rows'),
        (n) => tag(n, 'tr'),
      )
    : [];
  if (!cards.length && !explicitEmpty) throw Error('orwohaus-programme-inventory');
  // The sidebar is a venue statement about the dated Jam Session series, not a second inventory.
  const jamRoom = find(doc, (n) => attr(n, 'id') === 'text-14').some((n) =>
    /Jam-Session im ORWOhaus.*in der Backstage[- ]Bar/i.test(clean(n)),
  );

  /** @type {RowFact[]} */
  const rows = [];
  for (const [index, card] of cards.entries()) {
    const [when, what, excess] = find(card, (n) => tag(n, 'td'));
    if (!when || !what || excess) throw Error('orwohaus-row-layout');
    const dateText = clean(when);
    const [, start = '', last, showTime, endTime] =
      /^(\d{2}\.\d{2}\.\d{4})(?:\s*[-–]\s*(\d{2}\.\d{2}\.\d{4}))?(?:\s+(\d{2}:\d{2})\s*[-–]\s*(\d{2}:\d{2}))?$/.exec(
        dateText,
      ) ?? [];
    const date = civilDate(start);
    const end = last ? civilDate(last) : date;
    const validDate = date && end && end >= date;
    if (validDate && (date < scope.from || (scope.to && date > scope.to))) continue;

    const [anchor, extraAnchor] = find(what, (n) => tag(n, 'a'));
    const href = anchor && attr(anchor, 'href');
    const path =
      !extraAnchor &&
      /^(?:https:\/\/www\.orwohaus\.de)?(\/events\/[\w%-]+)\/?$/.exec(href ?? '')?.[1];
    const url = path ? `${origin}${path}/` : null;
    const annotations = find(what, (n) => tag(n, 'i'))
      .map(clean)
      .filter(Boolean);
    const status = annotations.find((text) => cancelled.test(text.replace(/[!.]$/, '')));
    const roomText = annotations.find((text) => text !== status);
    const rawTitle = anchor
      ? clean(anchor)
      : clean(what)
          .replace(roomText ?? '', '')
          .replace(status ?? '', '')
          .trim();
    const prefix = cancellationPrefix.exec(rawTitle);
    const suffix = !prefix && cancellationSuffix.exec(rawTitle);
    const marker = prefix?.[1] || (suffix && suffix[1]) || status;
    const title = (
      prefix
        ? rawTitle.slice(prefix[0].length)
        : suffix
          ? rawTitle.slice(0, suffix.index)
          : rawTitle
    ).trim();
    const room =
      roomText && /^(?:ORWOhaus e\.V\.\s*[-–—]\s*)?Showroom 104(?:, Berlin)?$/i.test(roomText)
        ? 'location:orwohaus-showroom-104'
        : roomText && /^(?:OHA!\s*)?Veranstaltungshalle(?:, Berlin)?$/i.test(roomText)
          ? 'location:orwohaus-oha'
          : (roomText && /^Backstage[- ]Bar(?:, Berlin)?$/i.test(roomText)) ||
              (!roomText &&
                jamRoom &&
                /^\/events\/jamsession-im-orwohaus-\d{4}-\d{2}-\d{2}$/.test(path || ''))
            ? 'location:orwohaus-backstage-bar'
            : undefined;
    const namedMain = roomText && /^ORWOhaus(?: e\.V\.)?(?:, Berlin)?$/i.test(roomText);
    if (roomText && !namedMain && !room && !/^verlegt\b/i.test(roomText))
      throw Error('orwohaus-unregistered-location');
    rows.push({
      locator: path ? `${path}/` : `page-${page}-row-${index + 1}`,
      title,
      show: { date: validDate ? date : '', time: showTime ?? null },
      ...(validDate &&
        (last || (endTime && showTime && endTime >= showTime)) && {
          end: { date: end, time: endTime ?? null },
        }),
      rawDateText: dateText || null,
      eventUrl: url ?? (anchor ? 'about:invalid' : null),
      occurrenceUrl: url,
      room: room ?? (namedMain ? 'location:orwohaus' : null),
      // The host recognizes Abgesagt; retain the original wording on other cancellation markers.
      noticeText: marker
        ? /^abgesagt\b/i.test(marker)
          ? marker
          : `Abgesagt — ${marker}`
        : roomText && /^verlegt\b/i.test(roomText)
          ? roomText
          : null,
    });
  }

  const hadRows = input.state === true || rows.length > 0;
  const emptyEvidence = !hadRows && !links.length;
  return {
    state: hadRows,
    page: {
      rows,
      links,
      emptyEvidence,
      termination: links.length ? null : emptyEvidence ? 'explicit-empty' : 'source-end',
      hydrationMatched: true,
      scopeProven: true,
      locationIds: [...source.servedLocationIds],
      evidenceLocator: inventory,
    },
  };
}
