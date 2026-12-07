const weekdays = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
const programme = 'https://www.yorckschloesschen.de/livemusik/';

/** @param {string} printed @param {string} from @param {TransitionHelpers} helpers */
function performanceDay(printed, from, helpers) {
  const match = /^(?:(So|Mo|Die?|Mi|Do|Fr|Sa)\.?\s+)?(\d{1,2})\.(\d{1,2})\.(?:\s*(\d{4}))?$/.exec(
    printed,
  );
  if (!match?.[2] || !match[3]) return '';
  const [, weekday, day, month, explicitYear] = match;
  const year = Number(from.slice(0, 4));
  for (const candidate of explicitYear ? [explicitYear] : [String(year), String(year + 1)]) {
    const date = helpers.dateFromParts(day, month, candidate);
    const utc = new Date(date);
    if (!Number.isFinite(utc.getTime()) || utc.toISOString().slice(0, 10) !== date) continue;
    if (!explicitYear && (date < from || date >= String(year + 1) + from.slice(4))) continue;
    // Check the weekday only after choosing the next civil date, not as a search for a later year.
    return !weekday || weekday.slice(0, 2) === weekdays[utc.getUTCDay()] ? date : '';
  }
  return '';
}

/** @param {TransitionInput} input @param {TransitionHelpers} helpers @returns {TransitionResult} */
export function transition({ response, context: { scope, source, referenceTime } }, helpers) {
  const { attr, cls, tag, findNodes, cleanText } = helpers;
  const readers = helpers.createHtmlReaders({
    hidden: (node) => attr(node, 'hidden') !== undefined || attr(node, 'aria-hidden') === 'true',
    isBlock: (node) => tag(node, 'p'),
  });
  if (response.url !== programme || !/^text\/html(?:;|$)/i.test(response.contentType ?? ''))
    throw Error('yorckschloesschen-programme-representation');
  const root = helpers.parseHtml(response.body);
  if (
    /\brel\s*=\s*"?next\b/i.test(response.safePaginationHeaders?.link ?? '') ||
    findNodes(root, (node) => /(?:^|\s)next(?:\s|$)/i.test(attr(node, 'rel') ?? '')).length
  )
    throw Error('yorckschloesschen-unresolved-continuation');
  const content = readers.one(
    root,
    (node) => attr(node, 'id') === 'content_area',
    'yorckschloesschen-content',
  );
  const matrix = readers.one(
    content,
    (node) => attr(node, 'id') === 'cc-matrix-2955009199',
    'yorckschloesschen-inventory',
  );
  const modules = (matrix.children ?? []).filter((node) => node.type === 'tag');
  const start = modules.findIndex(
    (node) =>
      cls(node, 'j-htmlCode') &&
      findNodes(node, (child) => tag(child, 'a') && attr(child, 'id') === 'termine').length === 1,
  );
  const end = modules.findIndex(
    (node, index) =>
      index > start &&
      cls(node, 'j-hr') &&
      findNodes(node, (child) => tag(child, 'hr')).length === 1,
  );
  const cards = modules.slice(start + 1, end);
  if (
    start < 0 ||
    end <= start + 1 ||
    !cards.every((node) => cls(node, 'j-hgrid')) ||
    modules.slice(end + 1).some((node) => !cls(node, 'j-spacing'))
  )
    throw Error('yorckschloesschen-inventory-boundary');

  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Berlin',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(Date.parse(referenceTime));
  const from =
    scope.kind === 'date-bounded' && scope.from && scope.from > today ? scope.from : today;
  const to = scope.kind === 'date-bounded' ? scope.to : null;
  const ids = new Set();
  /** @type {RowFact[]} */
  const rows = [];
  for (const card of cards) {
    const nativeId = attr(card, 'id') ?? '';
    const columns = (card.children ?? []).filter((node) => cls(node, 'cc-m-hgrid-column'));
    const [heading, timing] = columns;
    if (!/^cc-m-\d+$/.test(nativeId) || ids.has(nativeId) || !heading || !timing)
      throw Error('yorckschloesschen-card-layout');
    ids.add(nativeId);
    const [dateNode, titleNode] = readers.find(heading, (node) => tag(node, 'p'));
    const rawDateText = dateNode ? readers.clean(dateNode) : '';
    const date = performanceDay(rawDateText, today, helpers);
    if (date && (date < from || (to && date > to))) continue;

    // Jimdo separates artist, any additional billing lines, and trailing style copy with <br>.
    const rawTitle = titleNode ? readers.clean(titleNode) : '';
    if (/^Geschlossene Gesellschaft$/i.test(rawTitle)) continue;
    const strong = titleNode && readers.find(titleNode, (node) => tag(node, 'strong'))[0];
    const titleLines = [''];
    for (const part of strong?.children ?? []) {
      if (tag(part, 'br')) titleLines.push('');
      else titleLines[titleLines.length - 1] += readers.text(part);
    }
    const billing = titleLines.map(cleanText).filter(Boolean);
    const tail = billing.at(-1) ?? '';
    const title =
      billing.length > 1 && !/^Teil\s+\d+$/i.test(tail)
        ? billing.slice(0, -1).join(' ')
        : billing.join(' ') || rawTitle;
    const notes = readers.clean(timing);
    const clock = /\b(Beginn:\s*((?:[01]?\d|2[0-3]))(?:[:.]([0-5]\d))?\s*Uhr)\b/i.exec(notes);
    const time = clock?.[2] ? `${clock[2].padStart(2, '0')}:${clock[3] ?? '00'}` : null;
    const noticeText =
      /(?:^|\s)((?:abgesagt|verschoben|verlegt|ausverkauft)\b.*)/i.exec(notes)?.[1] ?? null;
    const links = titleNode ? readers.find(titleNode, (node) => tag(node, 'a')) : [];
    const href = links[0] ? (attr(links[0], 'href')?.trim() ?? '') : '';
    const eventUrl =
      links.length === 0
        ? null
        : links.length === 1 &&
            /^(?:https:\/\/www\.yorckschloesschen\.de\/|\/(?!\/))[^\\\s]/i.test(href)
          ? href
          : 'about:invalid';
    rows.push({
      locator: `#${nativeId}`,
      nativeId,
      rawDateText,
      title,
      eventUrl,
      noticeText,
      show: { date, time, rawTimeText: clock?.[1] ?? null },
    });
  }
  return {
    state: null,
    page: {
      rows,
      links: [],
      termination: rows.length ? 'source-end' : 'explicit-empty',
      emptyEvidence: rows.length === 0,
      hydrationMatched: true,
      scopeProven: true,
      locationIds: [...source.servedLocationIds],
      evidenceLocator: '#termine',
    },
  };
}
