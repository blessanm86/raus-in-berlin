const location = 'location:punchline-berlin';
const guestPage = 'https://www.weihnachtsbaeckerei-musical.de/tickets/berlin';
const guestSeries =
  'https://www.ticketmaster.de/die-weihnachtsb%C3%A4ckerei-punch-l!ne-club/venueartist/37057/1007287';
const guestClass = 'auw-multielement__christmas-bakery-event';
const tableSelector = 'section[data-section-name="show-table"]';
const weekdays = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];

/** @param {string} day @param {string} month @param {string} year @param {TransitionHelpers} helpers */
function civilDate(day, month, year, helpers) {
  const value = helpers.dateFromParts(day, month, year);
  const utc = new Date(value);
  return Number.isFinite(utc.getTime()) && utc.toISOString().slice(0, 10) === value ? value : '';
}

/** @param {TransitionInput} input @param {TransitionHelpers} helpers @returns {TransitionResult} */
export function transition(
  { response, state, context: { source, scope, referenceTime } },
  helpers,
) {
  const { body, url, contentType } = response;
  if (!/^text\/html\b/i.test(contentType ?? '') || !/<\/html>\s*(?:<!--[^]*?-->\s*)?$/i.test(body))
    throw Error('punchline-programme-response');

  const { attr, cls, tag, parseHtml, rawNodeText } = helpers;
  const doc = parseHtml(body);
  const { find, one, clean } = helpers.createHtmlReaders({
    hidden: (node) => tag(node, 'script') || tag(node, 'style') || node.name === 'svg',
    isBlock: (node) => tag(node, 'br'),
  });
  if (
    /\brel\s*=\s*["']?next\b/i.test(response.safePaginationHeaders?.link ?? '') ||
    find(doc, (node) => (attr(node, 'rel') ?? '').split(/\s+/).includes('next'), true).length
  )
    throw Error('punchline-unresolved-continuation');

  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(
    new Date(referenceTime),
  );
  const from =
    scope.kind === 'date-bounded' && scope.from && scope.from > today ? scope.from : today;
  const to = scope.kind === 'date-bounded' ? scope.to : null;
  const outside = (/** @type {string} */ date) => date && (date < from || (to && date > to));
  /** @type {RowFact[]} */
  const rows = [];
  /** @type {TransitionPage['links']} */
  const links = [];
  /** @type {{ start: string, end: string, hadRows: boolean } | null} */
  let next = null;
  let evidenceLocator = tableSelector;
  let hadRows = false;

  if (url === source.entryUrls[0] && state === null) {
    const table = one(
      doc,
      (node) => attr(node, 'data-section-name') === 'show-table',
      'punchline-show-table-missing',
    );
    const cards = find(table, (node) => cls(node, 'grid-cols-2') && cls(node, 'md:grid-cols-12'));
    // The table omits descriptions, but its own embedded data carries the slot-specific notices.
    const payload = find(doc, (node) => node.name === 'script', true)
      .flatMap((node) => {
        const match = /^self\.__next_f\.push\((\[1,.*\])\);?$/.exec(rawNodeText(node));
        return match?.[1] ? [JSON.parse(match[1])[1]] : [];
      })
      .join('');
    const models = payload.split('\n').flatMap((line) => {
      const match = /^[a-f0-9]+:(\[.*\])$/.exec(line);
      if (!match?.[1] || !line.includes('"formattedShowDates":')) return [];
      const model = JSON.parse(match[1])[3];
      return model?.title === 'Tickets' &&
        model.subtitle === 'Termine' &&
        Array.isArray(model.formattedShowDates)
        ? [model.formattedShowDates]
        : [];
    });
    /** @type {{day?: string, date?: string, time?: string, artistNames?: string, showName?: string, showDescription?: string, description?: string | null}[] | undefined} */
    const inventory = models[0];
    if (!cards.length || !inventory || models.length !== 1 || inventory.length !== cards.length)
      throw Error('punchline-inventory-mismatch');

    for (const [i, card] of cards.entries()) {
      const [name, dateCell] = (card.children ?? []).filter((node) => tag(node, 'div'));
      const slot = inventory[i];
      if (!name || !dateCell || !slot) throw Error('punchline-table-layout');
      const title = clean(name);
      const raw = clean(dateCell);
      const listedTitle = helpers.cleanText(`${slot.artistNames ?? ''} - ${slot.showName ?? ''}`);
      if (
        (title && title !== listedTitle) ||
        raw !== helpers.cleanText(`${slot.day ?? ''} ${slot.date ?? ''} ${slot.time ?? ''}`)
      )
        throw Error('punchline-slot-mismatch');
      const match = /^(\p{L}{2}) (\d{2})\.(\d{2})\.(\d{2})(?: (.*))?$/u.exec(raw);
      const day =
        match?.[2] && match[3] && match[4]
          ? civilDate(match[2], match[3], `20${match[4]}`, helpers)
          : '';
      const date = day && match?.[1] === weekdays[new Date(day).getUTCDay()] ? day : '';
      if (outside(date)) continue;
      const time = /^(\d{2}:\d{2}) Uhr$/.exec(match?.[5] ?? '')?.[1] ?? null;
      const hrefs = [
        ...new Set(find(card, (node) => tag(node, 'a')).map((node) => attr(node, 'href') ?? '')),
      ];
      const href = hrefs[0] ?? '';
      const validLink = hrefs.length === 1 && /^\/de\/shows\/[a-z0-9-]+$/.test(href);
      const noticeText =
        [slot.description, slot.showDescription]
          .flatMap((text) => (typeof text === 'string' ? text.split(/\r?\n/) : []))
          .map(helpers.cleanText)
          .find((text) =>
            /^(?:abgesagt|ausverkauft|verlegt|verschoben|fällt aus|sold out|cancelled|canceled|postponed|relocated)\b/i.test(
              text,
            ),
          ) ?? null;
      // This banner names a former date, not a different room. Do not use the room fallback for other relocations.
      const dateChange =
        /^Verlegt vom \d{1,2}\.\d{1,2}\.\d{4}(?: auf den \d{1,2}\.\d{1,2}\.\d{4})?\.(?: |$)/i.test(
          noticeText ?? '',
        );
      rows.push({
        title,
        locator: `${tableSelector} row ${i + 1}`,
        rawDateText: match ? `${match[1]} ${match[2]}.${match[3]}.${match[4]}` : raw,
        show: { date, time, rawTimeText: match?.[5] ?? null },
        eventUrl: validLink ? href : hrefs.length ? 'about:invalid' : null,
        nativeId: validLink
          ? `show:${href.slice('/de/shows/'.length)}:${date}:${time ?? ''}`
          : null,
        room: dateChange ? location : null,
        noticeText,
      });
    }

    const guestBanners = find(
      doc,
      (node) => attr(node, 'data-section-name') === 'content-highlight',
    ).filter(
      (node) =>
        find(node, (child) => tag(child, 'h3') && /^Zu Gast im PUNCH L!NE$/i.test(clean(child)))
          .length,
    );
    if (guestBanners.length) {
      const banner = guestBanners[0];
      if (
        !banner ||
        guestBanners.length !== 1 ||
        !find(banner, (node) => attr(node, 'href') === guestSeries).length
      )
        throw Error('punchline-unreviewed-guest-programme');
      const dates = /Vom (\d{2})\.(\d{2})\s*[-–]\s*(\d{2})\.(\d{2})\.(\d{4})\b/.exec(clean(banner));
      const start =
        dates?.[1] && dates[2] && dates[5] ? civilDate(dates[1], dates[2], dates[5], helpers) : '';
      const end =
        dates?.[3] && dates[4] && dates[5] ? civilDate(dates[3], dates[4], dates[5], helpers) : '';
      if (!start || !end || start > end) throw Error('punchline-guest-range-missing');
      if (end >= from && (!to || start <= to)) {
        links.push({ url: guestPage, kind: 'page', representation: 'html', reason: null });
        next = { start, end, hadRows: Boolean(rows.length) };
      }
    }
  } else if (url === guestPage && state !== null) {
    const guest = /** @type {{ start: string, end: string, hadRows: boolean }} */ (state);
    hadRows = guest.hadRows;
    evidenceLocator = `main.page-contents .${guestClass}`;
    const main = one(
      doc,
      (node) => tag(node, 'main') && cls(node, 'page-contents'),
      'punchline-guest-page-missing',
    );
    const heading = one(main, (node) => tag(node, 'h1'), 'punchline-guest-title-missing');
    const title = /^„(.+)“ in Berlin$/.exec(clean(heading))?.[1] ?? '';
    const year = guest.end.slice(0, 4);
    const cards = find(main, (node) => cls(node, guestClass));
    if (
      !cards.length ||
      title !== 'Die Weihnachtsbäckerei' ||
      !find(main, (node) => tag(node, 'h2') && clean(node) === `Termine ${year}`).length
    )
      throw Error('punchline-guest-inventory-missing');
    for (const card of cards) {
      const locator = `#${attr(card, 'id') ?? ''}`;
      const value = (/** @type {string} */ field) =>
        clean(one(card, (node) => cls(node, `${guestClass}__${field}`), 'punchline-guest-layout'));
      if (value('location') !== 'Berlin,' || value('venue') !== 'PUNCH L!NE')
        throw Error('punchline-guest-room-mismatch');
      const raw = value('date');
      const match = /^(\d{1,2})\.(\d{1,2})\.\s*\|\s*(.*)$/.exec(raw);
      const date = match?.[1] && match[2] ? civilDate(match[1], match[2], year, helpers) : '';
      if (date && (date < guest.start || date > guest.end))
        throw Error('punchline-guest-date-outside-run');
      if (outside(date)) continue;
      const time = /^(\d{1,2})(?:[.:]([0-5]\d))? Uhr$/.exec(match?.[3] ?? '');
      const tickets = find(card, (node) => tag(node, 'a'));
      const href = tickets[0] ? (attr(tickets[0], 'href') ?? '') : '';
      const ticketId =
        tickets.length === 1 &&
        /^https:\/\/tickets\.tivoli\.de\/eventim\.parawebshop\/webticket\/shop\?kassierer=webWB&event=(\d+)$/.exec(
          href,
        )?.[1];
      rows.push({
        title,
        locator,
        rawDateText: match ? `${match[1]}.${match[2]}. ${year}` : raw,
        show: {
          date,
          time: time?.[1] ? `${time[1].padStart(2, '0')}:${time[2] ?? '00'}` : null,
          rawTimeText: match?.[3] ?? null,
        },
        room: location,
        eventUrl: ticketId ? href : tickets.length ? 'about:invalid' : guestPage,
        nativeId: ticketId ? `tivoli:${ticketId}` : null,
        ticketUrls: ticketId ? [href] : [],
      });
    }
  } else throw Error('punchline-unexpected-response');

  const emptyEvidence = !links.length && !hadRows && !rows.length;
  return {
    state: next,
    page: {
      rows,
      links,
      evidenceLocator,
      emptyEvidence,
      termination: links.length ? null : emptyEvidence ? 'explicit-empty' : 'source-end',
      hydrationMatched: true,
      scopeProven: true,
      locationIds: [location],
    },
  };
}
