const months = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];
const weekdays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const programmeUrl = 'https://ausland.berlin/program/all?no_cache=1';
const archiveUrl = 'https://ausland.berlin/program/archive?no_cache=1';
const articlePrefix = 'https://ausland.berlin/event?no_cache=1&tx_news_pi1%5Bnews%5D=';
const eventUrlPattern = /^https:\/\/ausland\.berlin\/event\/[a-z0-9-]+\/?$/;

/** @param {string} day @param {string} month @param {string} year @param {TransitionHelpers} helpers */
function berlinDay(day, month, year, helpers) {
  const index = months.indexOf(month);
  if (index < 0) return '';
  const date = helpers.dateFromParts(day, String(index + 1), year);
  const utc = new Date(date);
  return Number.isFinite(utc.getTime()) && utc.toISOString().slice(0, 10) === date ? date : '';
}

/** @param {string} header @param {TransitionHelpers} helpers */
function headerDay(header, helpers) {
  const slot = /^(\w+), (\d{1,2}) (\w+), (\d{4})(?:\s+-.*)?$/.exec(header);
  const date = slot?.[2] && slot[3] && slot[4] ? berlinDay(slot[2], slot[3], slot[4], helpers) : '';
  return date && weekdays[new Date(date).getUTCDay()] === slot?.[1] ? date : '';
}

/** @param {string} text @param {string} label */
function labeledClock(text, label) {
  const match = new RegExp(
    `(?:^|[,;]\\s*)(?:${label})\\s*:?\\s*(\\d{1,2})(?::([0-5]\\d)m?|h)(?=\\s|[,;]|$)`,
    'i',
  ).exec(text);
  return match?.[1] && Number(match[1]) < 24
    ? { time: `${match[1].padStart(2, '0')}:${match[2] ?? '00'}`, rawTimeText: text }
    : null;
}

/** @param {TransitionHtmlNode} node @param {TransitionHelpers} helpers @returns {string} */
function withLineBreaks(node, helpers) {
  if (helpers.attr(node, 'hidden') !== undefined || helpers.attr(node, 'aria-hidden') === 'true')
    return '';
  if (helpers.tag(node, 'br')) return '\n';
  return node.type === 'text'
    ? (node.data ?? '')
    : (node.children ?? []).map((child) => withLineBreaks(child, helpers)).join('');
}

/** @param {string} hours @param {string} minutes @param {string} half */
function meridiemClock(hours, minutes, half) {
  return `${String((Number(hours) % 12) + (half.toLowerCase() === 'pm' ? 12 : 0)).padStart(2, '0')}:${minutes}`;
}

/** @param {TransitionInput} input @param {TransitionHelpers} helpers @returns {TransitionResult} */
export function transition(input, helpers) {
  const { attr, cls, parseHtml, tag } = helpers;
  const {
    response,
    context: { kind, scope, source, referenceTime },
  } = input;
  if (
    kind !== 'page' ||
    !/^text\/html(?:;|$)/i.test(response.contentType ?? '') ||
    !/<\/html\s*>\s*$/i.test(response.body)
  )
    throw Error('ausland-representation');
  const root = parseHtml(response.body);
  const html = helpers.createHtmlReaders({
    hidden: (node) => attr(node, 'hidden') !== undefined || attr(node, 'aria-hidden') === 'true',
    isBlock: (node) => tag(node, 'br'),
  });
  const page = /** @type {TransitionPage} */ ({
    rows: [],
    links: [],
    termination: null,
    emptyEvidence: false,
    hydrationMatched: true,
    scopeProven: true,
    locationIds: [...source.servedLocationIds],
    evidenceLocator: '.gridwrapper #events',
  });
  /** @type {string[]} */
  let pending;
  /** @type {string[]} */
  let displayed;
  let allOutside = true;
  const state =
    /** @type {{ pending: readonly string[], displayed: readonly string[], allOutside: boolean } | null} */ (
      input.state
    );
  if (state ? state.pending[0] !== response.url : response.url !== programmeUrl)
    throw Error('ausland-request-url');
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(
    new Date(referenceTime),
  );
  if (!state || response.url === archiveUrl) {
    const grid = html.one(root, (node) => cls(node, 'gridwrapper'), 'ausland-programme-grid');
    const nav = html.one(
      grid,
      (node) => attr(node, 'id') === 'events',
      'ausland-programme-inventory',
    );
    if (
      response.safePaginationHeaders?.link ||
      html.find(
        root,
        (node) =>
          (attr(node, 'rel') ?? '').split(/\s+/).includes('next') || cls(node, 'pagebrowser'),
      ).length
    )
      throw Error('ausland-unresolved-continuation');
    const inventory = html.clean(nav);
    if (!/^[1-9]\d*(?:,[1-9]\d*)*,?$/.test(inventory)) throw Error('ausland-programme-inventory');
    const cards = html.find(
      grid,
      (node) => tag(node, 'section') && cls(node, 'event') && cls(node, 'listitem'),
    );
    /** @param {TransitionHtmlNode} card */
    const permalink = (card) => {
      const urls = new Set(
        html
          .find(card, (node) => tag(node, 'a') && attr(node, 'itemprop') === 'url')
          .map((node) => (attr(node, 'href') ?? '').replace(/^\//, 'https://ausland.berlin/')),
      );
      const [url] = urls;
      if (!url || urls.size !== 1 || !eventUrlPattern.test(url))
        throw Error('ausland-card-permalink');
      return url.replace(/\/$/, '');
    };
    if (!state) {
      const ids = inventory.replace(/,$/, '').split(',');
      if (new Set(ids).size !== ids.length) throw Error('ausland-programme-inventory');
      pending = [archiveUrl, ...ids.map((id) => articlePrefix + id)];
      displayed = cards.map(permalink);
    } else {
      // Once its first session starts, a workshop can move to Archive while a second session remains upcoming.
      const yesterday = new Date(today);
      yesterday.setUTCDate(yesterday.getUTCDate() - 1);
      const oldest = yesterday.toISOString().slice(0, 10);
      let pastPrefix = false;
      const continuations = new Set();
      for (const card of cards) {
        const date = headerDay(
          html.clean(html.one(card, (node) => cls(node, 'date'), 'ausland-archive-date')),
          helpers,
        );
        if (!date) throw Error('ausland-archive-date');
        if (date < oldest) {
          pastPrefix = true;
          break;
        }
        if (date > today) throw Error('ausland-archive-order');
        const heading = html.one(card, (node) => tag(node, 'h2'), 'ausland-archive-title');
        if (/^workshop\b/i.test(html.clean(heading))) {
          const url = permalink(card);
          if (!state.displayed.includes(url)) continuations.add(`${url}?no_cache=1`);
        }
      }
      if (!pastPrefix) throw Error('ausland-archive-prefix-unproven');
      pending = [...state.pending.slice(1), ...continuations];
      displayed = [...state.displayed];
    }
    if (pending.length + (state ? 2 : 1) > source.maxRequests) throw Error('ausland-request-bound');
  } else {
    const current = html.one(
      root,
      (node) => attr(node, 'id') === 'currentevent',
      'ausland-article-id',
    );
    const id = html.clean(current);
    const archived = !response.url.startsWith(articlePrefix);
    if (!/^[1-9]\d*$/.test(id) || (!archived && response.url !== articlePrefix + id))
      throw Error('ausland-article-id');
    const article = html.one(
      root,
      (node) => tag(node, 'article') && cls(node, 'event'),
      'ausland-article',
    );
    const fields = html.one(
      article,
      (node) => cls(node, 'col50') && cls(node, 'right'),
      'ausland-article-fields',
    );
    const rawDateText = html.clean(
      html.one(fields, (node) => cls(node, 'date'), 'ausland-article-date'),
    );
    const date = headerDay(rawDateText, helpers);
    const title = html.clean(html.one(fields, (node) => tag(node, 'h2'), 'ausland-article-title'));
    const copy = html.one(
      fields,
      (node) => attr(node, 'id') === 'urlcopy',
      'ausland-article-permalink',
    );
    const eventUrl = html.clean(copy).replace(/\/$/, '');
    if (!eventUrlPattern.test(eventUrl) || (archived && response.url !== `${eventUrl}?no_cache=1`))
      throw Error('ausland-article-permalink');
    pending = state.pending.slice(1);
    displayed = state.displayed.filter((url) => url !== eventUrl);
    allOutside = state.allOutside;
    const lines = html
      .find(fields, (node) => tag(node, 'p') && !cls(node, 'date'))
      .flatMap((node) => withLineBreaks(node, helpers).split(/\n+/).map(helpers.cleanText))
      .filter(Boolean);
    const dates = archived ? [] : [{ date, raw: rawDateText }];
    // The current workshop template publishes a second dated session in prose, not in the grid.
    const sessions = lines.find((line) => /^A Two-Day Workshop:/i.test(line));
    if (sessions) {
      const pair = /^A Two-Day Workshop:\s*(\d{1,2})\s*&\s*(\d{1,2})\s+(\w+)\s+(\d{4})$/i.exec(
        sessions,
      );
      const first =
        pair?.[1] && pair[3] && pair[4] ? berlinDay(pair[1], pair[3], pair[4], helpers) : '';
      const second =
        pair?.[2] && pair[3] && pair[4] ? berlinDay(pair[2], pair[3], pair[4], helpers) : '';
      if (
        !first ||
        first !== date ||
        !second ||
        Date.parse(second) - Date.parse(first) !== 86_400_000
      )
        throw Error('ausland-workshop-dates');
      if (!archived || second >= today) dates.push({ date: second, raw: sessions });
    }
    const noticeText =
      [title, ...lines].find((line) =>
        /^(?:abgesagt|cancelled|canceled|verschoben|postponed|verlegt|relocated)\b/i.test(line),
      ) ?? null;
    const room = lines.find((line) => /^(?:location|venue|ort):\s*\S/i.test(line));
    if (
      room &&
      !/^(?:location|venue|ort):\s*ausland\b/i.test(room) &&
      !/^(?:verlegt|relocated)\b/i.test(noticeText ?? '')
    )
      throw Error('ausland-unresolved-room');
    const show = lines
      .map((line) => labeledClock(line, 'start|we start at|beginn|music/content'))
      .find(Boolean);
    // Only a standalone concert clock can fill a missing start on a single-session article.
    const concerts = !show && !sessions ? lines.filter((line) => /^concert:/i.test(line)) : [];
    const [concert] = concerts;
    const concertShow =
      concerts.length === 1 && concert && /^concert:\s*\d{1,2}:[0-5]\d$/i.test(concert)
        ? labeledClock(concert, 'concert')
        : null;
    const doors = lines.map((line) => labeledClock(line, 'doors|open|einlass')).find(Boolean);
    const end = lines
      .map((line) => {
        const clock = labeledClock(line.replace(/\s+and end\s+/i, '; end '), 'end|ende');
        return clock && { ...clock, rawTimeText: line };
      })
      .find(Boolean);
    const daily =
      sessions &&
      lines
        .map((line) =>
          /^([1-9]|1[0-2]):([0-5]\d) (am|pm)\s*[–-]\s*([1-9]|1[0-2]):([0-5]\d) (am|pm) each day\b/i.exec(
            line,
          ),
        )
        .find(Boolean);
    const dailyShow =
      daily && daily[1] && daily[2] && daily[3]
        ? meridiemClock(daily[1], daily[2], daily[3])
        : null;
    const dailyEnd =
      daily && daily[4] && daily[5] && daily[6]
        ? meridiemClock(daily[4], daily[5], daily[6])
        : null;
    for (const { date: day, raw } of dates) {
      if (
        day &&
        scope.kind === 'date-bounded' &&
        ((scope.from && day < scope.from) || (scope.to && day > scope.to))
      )
        continue;
      allOutside = false;
      page.rows.push({
        title,
        locator: `#currentevent=${id};date=${day || 'unresolved'}`,
        rawDateText: raw,
        show: {
          date: day,
          time: show?.time ?? concertShow?.time ?? dailyShow,
          rawTimeText: show?.rawTimeText ?? concertShow?.rawTimeText ?? (daily ? daily.input : null),
        },
        doors: doors ? { date: day, ...doors } : null,
        end: end
          ? { date: day, ...end }
          : daily && dailyEnd
            ? { date: day, time: dailyEnd, rawTimeText: daily.input }
            : null,
        room:
          room && !/^(?:verlegt|relocated)\b/i.test(noticeText ?? '') ? 'location:ausland' : null,
        noticeText,
        nativeId: day ? `${id}-${day}` : null,
        eventUrl,
      });
    }
    page.evidenceLocator = `#currentevent=${id}`;
  }
  const [next] = pending;
  if (next) {
    page.links.push({
      url: next,
      kind: 'page',
      representation: 'html',
      reason: null,
    });
    return { state: { pending, displayed, allOutside }, page };
  }
  if (displayed.length) throw Error('ausland-unmatched-programme-card');
  page.termination = 'source-end';
  page.emptyEvidence = allOutside;
  return { state: null, page };
}
