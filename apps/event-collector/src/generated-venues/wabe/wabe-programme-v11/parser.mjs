const mainId = 'layout-grid__area--maincontent';
const sharedAddress = 'Schönfließer Straße 7';
const weekday = ['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'];
const datePattern =
  /(?:(Sonntag|Montag|Dienstag|Mittwoch|Donnerstag|Freitag|Samstag|Sonnabend)[.,]?\s+)?(\d{1,2})\.(\d{1,2})\.(\d{4}\b)?/g;

/** @param {string} day @param {string} month @param {string | undefined} year @param {string} today */
function isoDate(day, month, year, today) {
  const y = Number(today.slice(0, 4));
  const suffix = `-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
  const date = year ? year + suffix : y + (suffix < today.slice(4) ? 1 : 0) + suffix;
  const stamp = Date.parse(date);
  return Number.isFinite(stamp) && new Date(stamp).toISOString().slice(0, 10) === date ? date : '';
}

/** @param {TransitionInput} input @param {TransitionHelpers} helpers @returns {TransitionResult} */
export function transition(input, helpers) {
  const {
    response,
    context: { kind, source, scope, referenceTime },
  } = input;
  if (
    kind !== 'page' ||
    response.url !== source.venuePageUrl ||
    !/^text\/html(?:;|$)/i.test(response.contentType ?? '')
  )
    throw Error('wabe-programme-representation');

  const { tag, attr, cls } = helpers;
  const html = helpers.createHtmlReaders({ hidden: () => false, isBlock: (n) => tag(n, 'p') });
  const text = /** @param {TransitionHtmlNode} node */ (node) =>
    html.clean(node).replaceAll('\u00ad', '');
  const doc = helpers.parseHtml(response.body);
  const main = html.one(doc, (n) => attr(n, 'id') === mainId, 'wabe-programme-inventory');
  if (
    response.safePaginationHeaders?.link ||
    html.find(doc, (n) => (attr(n, 'rel') ?? '').split(/\s+/).includes('next')).length ||
    html.find(
      main,
      (n) =>
        cls(n, 'pagination') ||
        attr(n, 'data-next-page') !== undefined ||
        ((tag(n, 'a') || tag(n, 'button')) &&
          /^(?:Weitere Veranstaltungen|Mehr laden|Load more)\b/i.test(text(n))),
    ).length
  ) {
    throw Error('wabe-unresolved-continuation');
  }
  const blocks = (main.children ?? []).filter((n) => n.name && !cls(n, 'anker-jumptocontact'));
  const end = blocks.findIndex(
    (n) => cls(n, 'modul-text_wichtig') && text(n) === 'Ergänzungen und Änderungen vorbehalten.',
  );
  const [intro, ...cards] = blocks.slice(0, end);
  const contact = blocks[end + 1];
  if (
    end < 2 ||
    !intro ||
    !cls(intro, 'modul-text_bild') ||
    !text(intro).includes(sharedAddress) ||
    !contact ||
    !cls(contact, 'modul-headline') ||
    !html.find(contact, (n) => attr(n, 'id') === 'kontakt').length ||
    blocks.slice(end + 1).some((n) => tag(n, 'section'))
  )
    throw Error('wabe-programme-inventory');

  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Berlin',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(Date.parse(referenceTime));
  /** @type {RowFact[]} */
  const rows = [];
  for (const card of cards) {
    if (!tag(card, 'section') || !cls(card, 'modul-text_bild')) throw Error('wabe-programme-card');
    const head = html.one(
      card,
      (n) => /^h[2-6]$/.test(n.name ?? '') && cls(n, 'title'),
      'wabe-card-heading',
    );
    const id = attr(head, 'id') ?? '';
    const heading = text(head);
    if (
      !/^headline_\d+_\d+$/.test(id) ||
      !/^Veranstaltung (?:der WABE|des Theaters unterm Dach)\b/.test(heading)
    ) {
      throw Error('wabe-card-heading');
    }
    const body = html.one(card, (n) => cls(n, 'textile'), 'wabe-card-body');
    const [schedule, titleNode, ...description] = html.find(body, (n) => tag(n, 'p'));
    const locator = `#${id}`;
    const titleLine = titleNode?.children ?? [];
    const firstBreak = titleLine.findIndex((n) => tag(n, 'br'));
    const titleParts = firstBreak < 0 ? titleLine : titleLine.slice(0, firstBreak);
    // Theater cards can put a genre or premiere label above the linked production title.
    const titleLink = titleLine.find(
      (n) => tag(n, 'a') && html.find(n, (part) => tag(part, 'strong')).length,
    );
    const firstBold = titleLine.find((n) => tag(n, 'strong'));
    const title = titleLink
      ? text(titleLink)
      : firstBold && titleParts.filter((n) => tag(n, 'strong')).length < 2
        ? text(firstBold)
        : helpers.cleanText(titleParts.map(html.text).join('')).replaceAll('\u00ad', '');
    const booking =
      schedule &&
      html.find(schedule, (n) => tag(n, 'a') && /(?:Vorverkauf|Reservierung)/i.test(text(n)))[0];
    const bookingHref = booking && attr(booking, 'href');
    const room =
      heading === 'Veranstaltung der WABE'
        ? null
        : heading === 'Veranstaltung des Theaters unterm Dach'
          ? 'location:wabe-theater-unterm-dach'
          : heading === 'Veranstaltung der WABE im Kesselhaus (Kulturbrauerei)'
            ? 'location:wabe-kesselhaus'
            : null;
    const paragraphs = description.map(text);
    const placeNotice = paragraphs
      .flatMap((p) => p.split(/(?<=[.!?])\s+/))
      .find((p) =>
        /(?:\bfindet (?:das Jubiläum |die Veranstaltung )?(?:diesmal |nun |jetzt )?(?:im|in der|am) .+ statt\b|^Veranstaltungsort:)/i.test(
          p,
        ),
      );
    const moved =
      heading !== 'Veranstaltung der WABE' && heading !== 'Veranstaltung des Theaters unterm Dach';
    const status = [titleNode && text(titleNode), ...paragraphs].find(
      (p) => p && /^(?:abgesagt|verschoben|ausverkauft|verlegt)(?:\s*[:!–-]|$)/i.test(p),
    );
    const unknownRelocation =
      (moved && room === null) ||
      (placeNotice && !(room === 'location:wabe-kesselhaus' && /Kesselhaus/.test(placeNotice))) ||
      (status && /^verlegt\b/i.test(status) && !moved);
    const noticeText =
      status ?? (moved || placeNotice ? `Verlegt: ${placeNotice ?? heading}` : null);
    const eventUrl = titleLink
      ? attr(titleLink, 'href') || 'about:invalid'
      : bookingHref &&
          /^https:\/\/(?:eventfrog\.de\/de\/p\/|www\.kesselhaus\.net\/de\/calendar\/)/.test(
            bookingHref,
          )
        ? bookingHref
        : null;
    // A known event physically hosted elsewhere is distinct from an unstated room.
    // The generated row contract has no missing-room drop code; reject an unknown move rather than use WABE.
    if (unknownRelocation) throw Error('wabe-unresolved-relocation');
    const facts = {
      title,
      locator,
      room,
      eventUrl,
      ticketUrls: bookingHref ? [bookingHref] : [],
      noticeText,
    };

    // Split only the publisher's schedule clauses (not the prose or booking links).
    const groups = [''];
    for (const part of schedule?.children ?? []) {
      if (tag(part, 'sup')) break;
      if (tag(part, 'br')) groups.push('');
      else groups[groups.length - 1] = (groups.at(-1) ?? '') + html.text(part);
    }
    let count = 0;
    for (const group of groups.join(';').split(/;|\/\s*(?=Weitere\b)/i)) {
      const line = helpers.cleanText(group.split('|')[0] ?? '');
      const dates = [...line.matchAll(datePattern)];
      for (const [index, match] of dates.entries()) {
        const [rawDateText, dayName, day = '', month = '', year] = match;
        const date = isoDate(day, month, year, today);
        const valid =
          date &&
          (!dayName ||
            weekday[new Date(date).getUTCDay()] ===
              (dayName === 'Sonnabend' ? 'Samstag' : dayName));
        count++;
        if (
          valid &&
          (date < today ||
            (scope.kind === 'date-bounded' &&
              ((scope.from && date < scope.from) || (scope.to && date > scope.to))))
        )
          continue;
        const tail = line.slice(match.index + rawDateText.length);
        // A trailing clock applies to consecutive dates with no intervening clock.
        const clock = /(?:^|[,\s])([01]?\d|2[0-3])[.:]([0-5]\d)\s*Uhr\b/.exec(tail);
        const time = clock?.[1] && clock[2] ? `${clock[1].padStart(2, '0')}:${clock[2]}` : null;
        rows.push({
          ...facts,
          rawDateText,
          show: { date: valid ? date : '', time, rawTimeText: clock?.[0].trim() ?? null },
          nativeId: `${id}:${date || `invalid-${index}`}`,
        });
      }
    }
    if (!count) rows.push({ ...facts, show: { date: '', time: null } });
  }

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
      evidenceLocator: `#${mainId}`,
    },
  };
}
