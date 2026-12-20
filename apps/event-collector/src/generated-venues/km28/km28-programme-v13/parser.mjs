const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const weekdays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const noticePattern =
  /\b(?:abgesagt|cancelled|canceled|verschoben|postponed|verlegt|relocated|sold out|ausverkauft)\b/i;

/** @param {string} text @param {string} today */
function programmeDate(text, today) {
  const [, monthName, day, weekday, explicitYear] =
    /^([a-z]{3})\s+(\d{1,2})\s+([a-z]+)(?:\s+(\d{4}))?$/i.exec(text) ?? [];
  const month = months.indexOf(monthName?.toLowerCase() ?? '') + 1;
  if (!month || !day || !weekday) return '';
  const monthDay = `${String(month).padStart(2, '0')}-${day.padStart(2, '0')}`;
  const year = Number(today.slice(0, 4));
  const currentYearDate = `${year}-${monthDay}`;
  /** @param {string} date */
  const matches = (date) => {
    const utc = new Date(date);
    return (
      Number.isFinite(utc.getTime()) &&
      utc.toISOString().slice(0, 10) === date &&
      weekdays[utc.getUTCDay()]?.toLowerCase() === weekday.toLowerCase()
    );
  };
  if (explicitYear) {
    const date = `${explicitYear}-${monthDay}`;
    return matches(date) ? date : '';
  }
  // The monthly home programme retains elapsed cards for the current month.
  // Their civil weekday confirms a past date; never roll them into a new performance.
  if (
    currentYearDate.slice(0, 7) === today.slice(0, 7) &&
    currentYearDate < today &&
    matches(currentYearDate)
  )
    return currentYearDate;
  const next = currentYearDate >= today ? currentYearDate : `${year + 1}-${monthDay}`;
  return next < `${year + 1}${today.slice(4)}` && matches(next) ? next : '';
}

/** @param {string[]} lines @param {string} label @param {string} date @returns {RowClock | null} */
function clock(lines, label, date) {
  const pattern = new RegExp(`(?:^|/\\s*)${label}\\b\\s*:?\\s*`, 'i');
  const stated = lines.filter((line) => pattern.test(line));
  if (stated.length !== 1 || !stated[0]) return null;
  const raw = stated[0].split(pattern)[1]?.trim() ?? '';
  const time = /^((?:[01]?\d|2[0-3]):[0-5]\d)\b/.exec(raw)?.[1];
  return {
    date,
    time: time?.padStart(5, '0') ?? null,
    rawTimeText: raw.split('/')[0]?.trim() || null,
  };
}

/** @param {TransitionInput} input @param {TransitionHelpers} helpers @returns {TransitionResult} */
export function transition(input, helpers) {
  const {
    response,
    context: { kind, referenceTime, scope, source },
  } = input;
  const { attr, tag, parseHtml, findNodes } = helpers;
  if (kind !== 'page' || !/^text\/html(?:;|$)/i.test(response.contentType ?? ''))
    throw Error('km28-programme-representation');

  const root = parseHtml(response.body);
  const html = helpers.createHtmlReaders({
    hidden: (node) => tag(node, 'script') || tag(node, 'style'),
    isBlock: (node) => tag(node, 'p') || tag(node, 'div'),
  });
  const [programme, extra] = html.find(root, (node) => attr(node, 'jsname') === 'ZBtY8b');
  if (!programme || extra) throw Error('km28-programme-layout');
  const sections = programme.children?.filter((node) => tag(node, 'section')) ?? [];
  const paragraphs = (/** @type {TransitionHtmlNode} */ node) =>
    html.find(node, (child) => tag(child, 'p'));
  const defaultsAt = sections.findIndex((section) =>
    paragraphs(section).some((p) => /^Doors\b.*\/\s*Start time\b/i.test(html.clean(p))),
  );
  const footerAt = sections.findIndex((section) =>
    paragraphs(section).some((p) => /\bKM28 newsletter\b/i.test(html.clean(p))),
  );
  if (defaultsAt < 0 || footerAt <= defaultsAt + 1) throw Error('km28-programme-layout');
  if (
    response.safePaginationHeaders?.link ||
    findNodes(root, (node) => /(?:^|\s)next(?:\s|$)/i.test(attr(node, 'rel') ?? '')).length
  )
    throw Error('km28-unresolved-continuation');

  const expand = (/** @type {TransitionHtmlNode} */ node) =>
    attr(node, 'role') === 'button' && attr(node, 'aria-expanded') === 'false';
  const defaultSection = sections[defaultsAt];
  if (
    !defaultSection ||
    sections.some(
      (section, index) =>
        (index <= defaultsAt || index >= footerAt) && html.find(section, expand).length,
    )
  )
    throw Error('km28-programme-layout');
  const defaultLines = paragraphs(defaultSection).map(html.clean);
  const programmeSections = sections.slice(defaultsAt + 1, footerAt);
  const lastSection = programmeSections.at(-1);
  // The year-end sign-off is a standalone note, never an occurrence or proof of an empty programme.
  if (
    lastSection &&
    html.clean(lastSection) === 'Back in January!' &&
    paragraphs(lastSection).length === 1 &&
    !html.find(
      lastSection,
      (node) => tag(node, 'a') || tag(node, 'button') || attr(node, 'role') === 'button',
    ).length
  )
    programmeSections.pop();
  if (!programmeSections.length) throw Error('km28-programme-layout');
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Berlin',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(referenceTime));
  /** @type {RowFact[]} */
  const rows = [];
  for (const section of programmeSections) {
    const id = attr(section, 'id') ?? '';
    const [header, extraHeader] = html.find(section, (node) => (node.children ?? []).some(expand));
    if (!/^h\.[a-f0-9]+_\d+$/.test(id) || !header || extraHeader)
      throw Error('km28-programme-layout');
    const [dateLine, titleLine] = paragraphs(header);
    const rawDateText = dateLine ? html.clean(dateLine) : '';
    const title = titleLine ? html.clean(titleLine) : '';
    const date = programmeDate(rawDateText, today);
    if (
      date &&
      (date < today ||
        (scope.kind === 'date-bounded' &&
          ((scope.from && date < scope.from) || (scope.to && date > scope.to))))
    )
      continue;
    const lines = paragraphs(section)
      .filter((p) => p !== dateLine && p !== titleLine)
      .map(html.clean);
    const startLabel = 'Start(?: time)?';
    const hasOverride = (/** @type {string} */ label) =>
      lines.some((line) => new RegExp(`(?:^|/\\s*)${label}\\b`, 'i').test(line));
    const statedVenue = lines.find((line) => /^(?:venue|location):\s*\S/i.test(line));
    const mainVenue = statedVenue && /:\s*KM28\s*$/i.test(statedVenue);
    const notice = [title, ...lines].find((line) => noticePattern.test(line)) ?? null;
    if (statedVenue && !mainVenue && !/^(?:verlegt|relocated)\b/i.test(notice ?? ''))
      throw Error('km28-unresolved-location');
    const eventLink = html
      .find(section, (node) => tag(node, 'a'))
      .find((node) => /^(?:event page|event details)$/i.test(html.clean(node)));
    const href = eventLink ? (attr(eventLink, 'href') ?? '') : null;
    rows.push({
      nativeId: date ? `${id}:${date}` : null,
      locator: `section[id="${id}"]`,
      title,
      rawDateText,
      show: clock(hasOverride(startLabel) ? lines : defaultLines, startLabel, date) ?? {
        date,
        time: null,
      },
      doors: date ? clock(hasOverride('Doors') ? lines : defaultLines, 'Doors', date) : null,
      noticeText: notice,
      room: mainVenue ? 'location:km28' : null,
      eventUrl:
        href === null || /^(?:https:\/\/www\.km28\.de\/|\/(?!\/)|#)/i.test(href)
          ? href
          : 'about:invalid',
    });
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
      evidenceLocator: 'section: KM28 newsletter',
    },
  };
}
