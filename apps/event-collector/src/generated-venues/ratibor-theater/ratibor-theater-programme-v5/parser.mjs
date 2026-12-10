const weekdayNames = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
const clock = /^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/;
const dateTime = /^(\d{4}-\d{2}-\d{2})(?:[ T](\S+))?$/;
const ticketLink = /^https:\/\/gorillas\.billeto\.net\/basket\/event\/1\/-?\d+(?:\?lang=de)?$/;
const showLink = /^(?:https:\/\/ratibortheater\.de)?\/shows\/[^/?#\s]+\/?$/;

/** @param {string} date */
function weekday(date) {
  const day = new Date(date);
  return Number.isFinite(day.getTime()) && day.toISOString().slice(0, 10) === date
    ? weekdayNames[day.getUTCDay()]
    : undefined;
}

/** @param {TransitionInput} input @param {TransitionHelpers} helpers @returns {TransitionResult} */
export function transition({ response, context: { source, scope, referenceTime } }, helpers) {
  const { attr, cls, tag, parseHtml, dateFromParts, germanMonthNumber } = helpers;
  const { find, one, clean } = helpers.createHtmlReaders({
    hidden: (node) => ['svg', 'script', 'style'].some((name) => tag(node, name)),
    isBlock: (node) => tag(node, 'br'),
  });
  const { url, body, contentType, safePaginationHeaders } = response;
  if (
    url !== source.venuePageUrl ||
    !/^text\/html\b/i.test(contentType ?? '') ||
    !/<\/html>\s*$/i.test(body)
  ) {
    throw Error('ratibor-programme-response');
  }
  const doc = parseHtml(body);
  const schedule = one(
    doc,
    (node) => tag(node, 'ul') && cls(node, 'schedule'),
    'ratibor-programme-list',
  );
  if (
    /\brel\s*=\s*["']?next\b/i.test(safePaginationHeaders?.link ?? '') ||
    find(doc, (node) => /(?:^|\s)next(?:\s|$)/i.test(attr(node, 'rel') ?? '')).length
  ) {
    throw Error('ratibor-programme-continuation');
  }
  const items = (schedule.children ?? []).filter((node) => node.type === 'tag');
  if (!items.length || items.some((node) => !tag(node, 'li') || !cls(node, 'schedule__item'))) {
    throw Error('ratibor-programme-inventory');
  }

  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(
    Date.parse(referenceTime),
  );
  const year = Number(today.slice(0, 4));
  const titles = find(doc, (node) => tag(node, 'symbol') && attr(node, 'id') === 'sold-out', true);
  const soldOutTitle = titles[0] && find(titles[0], (node) => tag(node, 'title'))[0];
  /** @type {RowFact[]} */
  const rows = [];
  for (const [index, item] of items.entries()) {
    /** @param {string} name */
    const byClass = (name) => find(item, (node) => cls(node, `schedule__${name}`))[0];
    /** @param {TransitionHtmlNode | undefined} node */
    const copy = (node) => (node ? clean(node) : '');
    const dateBlock = byClass('day-block');
    const when = dateBlock && find(dateBlock, (node) => tag(node, 'time'))[0];
    const machine = when && attr(when, 'datetime');
    const published = machine === undefined ? null : dateTime.exec(machine);
    let date = published?.[1] ?? '';
    if (machine === undefined) {
      const day = /^(\d{1,2})\.$/.exec(copy(byClass('day')))?.[1];
      const month = germanMonthNumber(copy(byClass('month')));
      const dayName = copy(byClass('day-of-week'));
      if (day && month) {
        const thisYear = dateFromParts(day, String(month), String(year));
        const next =
          thisYear >= today ? thisYear : dateFromParts(day, String(month), String(year + 1));
        const actualWeekday = weekday(next);
        if (actualWeekday && (!dayName || dayName === actualWeekday)) date = next;
      }
    }
    if (
      weekday(date) &&
      (date < today ||
        (scope.kind === 'date-bounded' &&
          ((scope.from && date < scope.from) || (scope.to && date > scope.to))))
    )
      continue;

    const title = byClass('show-name');
    const toggleId = title && attr(title, 'for');
    const nativeId =
      toggleId &&
      /^\d+$/.test(toggleId) &&
      find(
        item,
        (node) =>
          tag(node, 'input') && cls(node, 'schedule__desc-toggle') && attr(node, 'id') === toggleId,
        true,
      ).length === 1
        ? toggleId
        : null;
    const tickets = byClass('show-tickets');
    const ticket =
      tickets && find(tickets, (node) => tag(node, 'a') && cls(node, 'schedule__button'))[0];
    const ticketHref = ticket && attr(ticket, 'href');
    const detail = byClass('show-desc');
    const detailLink =
      detail &&
      find(
        detail,
        (node) =>
          tag(node, 'a') &&
          (showLink.test(attr(node, 'href') ?? '') || clean(node) === 'Mehr über diese Show'),
      )[0];
    const detailHref = detailLink && attr(detailLink, 'href');
    const ticketCopy = copy(tickets);
    const soldOutIcon =
      tickets &&
      find(
        tickets,
        (node) =>
          tag(node, 'use') && (attr(node, 'href') ?? attr(node, 'xlink:href')) === '#sold-out',
        true,
      ).length > 0;
    const rawTimeText = copy(byClass('show-time'));
    const time = published?.[2] ?? rawTimeText;
    rows.push({
      locator: `ul.schedule > li:nth-child(${index + 1})`,
      title: copy(title),
      rawDateText: copy(dateBlock) || null,
      show: {
        date,
        time: clock.test(time) ? time : null,
        rawTimeText: rawTimeText || null,
      },
      nativeId,
      eventUrl:
        ticketHref !== undefined
          ? ticketLink.test(ticketHref)
            ? ticketHref
            : 'about:invalid'
          : detailLink
            ? detailHref && showLink.test(detailHref)
              ? detailHref
              : 'about:invalid'
            : null,
      ticketUrls: ticketHref && ticketLink.test(ticketHref) ? [ticketHref] : [],
      noticeText:
        (ticketCopy && ticketCopy !== 'Tickets'
          ? ticketCopy
          : soldOutIcon
            ? copy(soldOutTitle)
            : '') || null,
    });
  }
  return {
    state: null,
    page: {
      rows,
      links: [],
      termination: rows.length ? 'source-end' : 'explicit-empty',
      emptyEvidence: !rows.length,
      hydrationMatched: true,
      scopeProven: true,
      evidenceLocator: 'ul.schedule',
      locationIds: [...source.servedLocationIds],
    },
  };
}
