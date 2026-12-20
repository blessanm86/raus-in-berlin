const listId = 'eventim_events_ul_list';
const location = 'location:quatsch-comedy-club';
const weekdays = ['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'];
const clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

/** @param {string} text @param {TransitionHelpers} helpers */
function dayOf(text, helpers) {
  const parts = /^(\p{L}+) (\d{2})\.(\d{2})\.(\d{4})$/u.exec(text);
  if (!parts?.[2] || !parts[3] || !parts[4]) return '';
  const day = helpers.dateFromParts(parts[2], parts[3], parts[4]);
  const utc = new Date(day);
  return Number.isFinite(utc.getTime()) &&
    utc.toISOString().slice(0, 10) === day &&
    parts[1] === weekdays[utc.getUTCDay()]
    ? day
    : '';
}

/** @param {string} href */
function ticketId(href) {
  const inHouse =
    /^https:\/\/quatsch-comedy-club\.eventim-inhouse\.de\/webshop\/webticket\/shop\?event=(\d+)(?:&[^\s\\#]*)?(?:#[^\s\\]*)?$/.exec(
      href,
    )?.[1];
  if (inHouse) return `inhouse:${inHouse}`;
  const publicEvent =
    /^https:\/\/www\.eventim\.de\/event\/[^/?#\s\\]+-(\d+)\/(?:[?#][^\s\\]*)?$/.exec(href)?.[1];
  if (publicEvent) return `eventim:${publicEvent}`;
  const light =
    /^https:\/\/www\.eventim-light\.com\/de\/a\/[a-f0-9]+\/e\/([a-f0-9]+)\/?(?:[?#][^\s\\]*)?$/.exec(
      href,
    )?.[1];
  return light ? `light:${light}` : null;
}

/** @typedef {{ index: number, advertised: string[], found: string[], hadRows: boolean }} Cursor */
/** @param {TransitionInput} input @param {TransitionHelpers} helpers @returns {TransitionResult} */
export function transition(
  { response, state, context: { source, scope, referenceTime } },
  helpers,
) {
  const cursor = /** @type {Cursor | null} */ (state);
  const index = cursor?.index ?? 0;
  const { body, url, contentType } = response;
  if (
    url !== source.entryUrls[index] ||
    !/^text\/html\b/i.test(contentType ?? '') ||
    !/<\/html>\s*(?:<!--[^]*?-->\s*)?$/i.test(body)
  )
    throw Error('quatsch-programme-response');

  const { attr, cls, tag, parseHtml, findNodes, rawNodeText } = helpers;
  const doc = parseHtml(body);
  const { find, one, clean } = helpers.createHtmlReaders({
    hidden: (node) => tag(node, 'svg') || tag(node, 'script') || tag(node, 'style'),
    isBlock: (node) => tag(node, 'br'),
  });
  const block = one(
    doc,
    (node) =>
      attr(node, 'id') === 'eventim_calendar_block_list' && attr(node, 'data-city') === 'Berlin',
    'quatsch-berlin-programme-missing',
  );
  const inventory = one(block, (node) => attr(node, 'id') === listId, 'quatsch-inventory-missing');
  if (
    /\brel\s*=\s*["']?next\b/i.test(response.safePaginationHeaders?.link ?? '') ||
    find(doc, (node) => (attr(node, 'rel') ?? '').split(/\s+/).includes('next')).length ||
    find(block, (node) => attr(node, 'data-next') !== undefined || cls(node, 'pagination')).length
  )
    throw Error('quatsch-unresolved-continuation');
  const cards = (inventory.children ?? []).filter((node) => tag(node, 'ul') && cls(node, 'event'));
  const ids = new Set(cards.map((node) => attr(node, 'id')));
  if (!cards.length || ids.size !== cards.length || cards.some((_, i) => !ids.has(`event_${i}`)))
    throw Error('quatsch-inventory-layout');

  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(
    Date.parse(referenceTime),
  );
  const advertised = cursor?.advertised ?? [];
  if (!cursor) {
    // The city-wide date picker resides on the Live Show page, but targets the separate day widget.
    const picker = one(
      doc,
      (node) =>
        tag(node, 'div') &&
        attr(node, 'id') === 'eventim_calendar_block' &&
        attr(node, 'data-city') === 'Berlin',
      'quatsch-berlin-picker-missing',
    );
    if (!find(picker, (node) => attr(node, 'id') === 'eventim-book').length)
      throw Error('quatsch-berlin-picker-missing');
    const data = findNodes(doc, (node) => tag(node, 'script'))
      .map(rawNodeText)
      .flatMap((script) => [...script.matchAll(/\bvar eventim_ajax_object = (\{[^\n]+\});/g)]);
    const dates = data.length === 1 && data[0]?.[1] ? JSON.parse(data[0][1])?.dates : null;
    if (
      !Array.isArray(dates) ||
      !dates.length ||
      dates.some((date) => typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date))
    )
      throw Error('quatsch-picker-dates-missing');
    advertised.push(
      ...[...new Set(/** @type {string[]} */ (dates))].filter((date) => date >= today),
    );
  }

  const found = new Set(cursor?.found);
  /** @type {RowFact[]} */
  const rows = [];
  for (const card of cards) {
    const title = find(card, (node) => cls(node, 'title_name'))
      .map(clean)
      .join(' ');
    const field = (/** @type {string} */ icon) =>
      find(
        card,
        (node) =>
          tag(node, 'li') &&
          (node.children ?? []).some((child) => tag(child, 'i') && cls(child, icon)),
      )
        .map(clean)
        .join(' ');
    const rawDateText = field('icon-qcccalendar');
    const date = dayOf(rawDateText, helpers);
    if (date >= today) found.add(date);
    if (
      date &&
      (date < today ||
        (scope.kind === 'date-bounded' &&
          ((scope.from && date < scope.from) || (scope.to && date > scope.to))))
    )
      continue;

    const time = field('icon-qcctime');
    const printedRoom = field('icon-qccmap');
    const notes = find(card, (node) => cls(node, 'show-read-more')).flatMap((node) =>
      find(node, (child) => tag(child, 'li')).map(clean),
    );
    const noticeText =
      notes.find((text) =>
        /^(?:abgesagt|fällt aus|verschoben|verlegt|ausverkauft)\b/i.test(text),
      ) ?? null;
    if (
      (printedRoom && printedRoom !== 'Quatsch Comedy Club Berlin') ||
      /\b(?:verlegt|relocated)\b/i.test(`${title} ${noticeText ?? ''}`)
    )
      throw Error(`quatsch-unregistered-room:#${attr(card, 'id')}`);
    const doorsText = notes.find((text) => /^Einlass:/i.test(text));
    const doorsParts = /^Einlass:\s*(\d{1,2})[.:]([0-5]\d) Uhr$/i.exec(doorsText ?? '');
    const doors = doorsParts?.[1] ? `${doorsParts[1].padStart(2, '0')}:${doorsParts[2]}` : '';
    const links = find(card, (node) => cls(node, 'event_buy_button')).flatMap((node) =>
      find(node, (child) => tag(child, 'a')),
    );
    const href = links[0] ? (attr(links[0], 'href') ?? '').trim() : '';
    const eventUrl =
      links.length === 1 && /^(?:https:\/\/|\/(?!\/))[^\s\\]+$/.test(href)
        ? href
        : links.length
          ? 'about:invalid'
          : null;
    rows.push({
      locator: `#${attr(card, 'id')}`,
      nativeId: ticketId(href),
      title,
      rawDateText: rawDateText || null,
      show: { date, time: clock.test(time) ? time : null, rawTimeText: time || null },
      ...(date &&
        doorsText &&
        clock.test(doors) &&
        (!clock.test(time) || doors <= time) && {
          doors: { date, time: doors, rawTimeText: doorsText },
        }),
      eventUrl,
      ticketUrls: eventUrl === href ? [href] : [],
      room: printedRoom ? location : null,
      noticeText,
    });
  }

  const last = index === source.entryUrls.length - 1;
  if (last && (found.size !== advertised.length || advertised.some((date) => !found.has(date))))
    throw Error('quatsch-programme-picker-mismatch');
  const hadRows = Boolean(cursor?.hadRows || rows.length);
  const emptyEvidence = last && !hadRows;
  return {
    state: last ? null : { index: index + 1, advertised, found: [...found], hadRows },
    page: {
      rows,
      links: [],
      termination: emptyEvidence ? 'explicit-empty' : 'source-end',
      hydrationMatched: true,
      scopeProven: true,
      emptyEvidence,
      evidenceLocator: `#${listId}`,
      locationIds: [location],
    },
  };
}
