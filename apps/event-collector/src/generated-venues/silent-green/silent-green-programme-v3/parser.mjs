const origin = 'https://www.silent-green.net';
const weekdays = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
const rooms = {
  'Gesamtes Gelände': 'location:silent-green',
  Kuppelhalle: 'location:silent-green-kuppelhalle',
  Betonhalle: 'location:silent-green-betonhalle',
  'Atelier 2': 'location:silent-green-atelier-2',
};

/** @param {string} value */
function detail(value) {
  const path = value.startsWith(origin + '/') ? value.slice(origin.length) : value;
  const dated = /^\/programm\/detail\/(\d{4})\/(\d{1,2})\/(\d{1,2})\/([^/?#\s]+)$/.exec(path);
  const withQuery =
    /^\/programm\/detail\/([^/?#\s]+)(?:\?tx_news_pi1%5Bday%5D=(\d{1,2})&tx_news_pi1%5Bmonth%5D=(\d{1,2})&tx_news_pi1%5Byear%5D=(\d{4})&cHash=[a-f0-9]+)?$/i.exec(
      path,
    );
  const slug = dated?.[4] ?? withQuery?.[1];
  const year = dated?.[1] ?? withQuery?.[4];
  const month = dated?.[2] ?? withQuery?.[3];
  const day = dated?.[3] ?? withQuery?.[2];
  return slug
    ? {
        slug,
        url: origin + path,
        date:
          year && month && day ? `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}` : null,
      }
    : null;
}

/** @param {TransitionInput} input @param {TransitionHelpers} helpers @returns {TransitionResult} */
export function transition(
  { state, context: { source, scope, referenceTime, kind }, response },
  helpers,
) {
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Berlin',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(referenceTime));
  const from =
    scope.kind === 'date-bounded' && scope.from && scope.from > today ? scope.from : today;
  const to = scope.kind === 'date-bounded' ? scope.to : null;
  const selected = (/** @type {string} */ date) => date >= from && (!to || date <= to);
  const { url, body, contentType } = response;
  /** @type {TransitionPage} */
  const page = {
    rows: [],
    links: [],
    termination: null,
    emptyEvidence: false,
    hydrationMatched: true,
    scopeProven: true,
    locationIds: [...source.servedLocationIds],
    evidenceLocator: 'sitemap:news_event',
  };
  /** @param {string} nextUrl @param {'page'|'month'} nextKind */
  const follow = (nextUrl, nextKind) =>
    page.links.push({
      url: nextUrl,
      kind: nextKind,
      representation: nextKind === 'month' ? 'html' : null,
      reason: null,
    });
  // The engine freezes each input; replace the copied fields rather than mutating prior state.
  const prior =
    /** @type {{shards: string[], expected: string[], month: string, emptyMonths: number, emitted: number} | null} */ (
      state
    );
  const crawl = prior
    ? { ...prior }
    : { shards: [], expected: [], month: today.slice(0, 7), emptyMonths: 0, emitted: 0 };

  if (kind === 'page') {
    if (!/^(?:application|text)\/xml(?:;|$)/i.test(contentType ?? ''))
      throw Error('silent-green-not-sitemap-xml');
    const isIndex = url === `${origin}/sitemap.xml` && state === null;
    if (!isIndex && url !== crawl.shards[0]) throw Error('silent-green-unexpected-sitemap');
    const inner = isIndex
      ? /<sitemapindex\b[^>]*>([\s\S]*)<\/sitemapindex>\s*$/.exec(body)?.[1]
      : /<urlset\b[^>]*>([\s\S]*)<\/urlset>\s*$/.exec(body)?.[1];
    const items = [
      ...(inner ?? '').matchAll(
        isIndex
          ? /<sitemap>\s*<loc>([^<]+)<\/loc>[\s\S]*?<\/sitemap>/g
          : /<url>\s*<loc>([^<]+)<\/loc>[\s\S]*?<\/url>/g,
      ),
    ];
    if (
      !items.length ||
      inner?.split(isIndex ? '<sitemap>' : '<url>').length !== items.length + 1 ||
      inner.split('<loc>').length !== items.length + 1
    )
      throw Error('silent-green-incomplete-sitemap');
    const urls = items.map((match) => helpers.decodeEntities(match[1] ?? ''));
    if (isIndex) {
      const shards = urls.filter((link) => /[?&]sitemap=news_event(?:&|$)/.test(link));
      if (
        !shards.length ||
        new Set(shards).size !== shards.length ||
        shards.some(
          (link) =>
            !/^https:\/\/www\.silent-green\.net\/sitemap\.xml\?(?:page=\d+&)?sitemap=news_event&cHash=[a-f0-9]+$/.test(
              link,
            ),
        )
      )
        throw Error('silent-green-invalid-sitemap-shards');
      crawl.shards = shards;
    } else {
      crawl.shards = crawl.shards.slice(1);
      const expected = new Set(crawl.expected);
      for (const link of urls) {
        const event = detail(link);
        const date = event?.date;
        if (
          !event ||
          !date ||
          !Number.isFinite(Date.parse(date)) ||
          new Date(date).toISOString().slice(0, 10) !== date
        )
          throw Error('silent-green-undated-sitemap-event');
        if (selected(date)) expected.add(`${date}|${event.slug}`);
      }
      crawl.expected = [...expected];
    }
    const next = crawl.shards[0];
    if (next) follow(next, 'page');
    else follow(source.venuePageUrl, 'month');
    return { state: crawl, page };
  }

  if (kind !== 'month' || !/^text\/html(?:;|$)/i.test(contentType ?? ''))
    throw Error('silent-green-not-calendar');
  const monthDate = new Date(`${crawl.month}-01T00:00:00Z`);
  const month = monthDate.getUTCMonth() + 1;
  const year = monthDate.getUTCFullYear();
  const nextDate = new Date(Date.UTC(year, month, 1));
  const nextPath = `/programm/${nextDate.getUTCFullYear()}/${nextDate.getUTCMonth() + 1}`;
  const expectedUrl =
    crawl.month === today.slice(0, 7)
      ? source.venuePageUrl
      : `${source.venuePageUrl}/${year}/${month}`;
  if (url !== expectedUrl) throw Error('silent-green-unexpected-calendar-url');
  const { attr, cls, tag, parseHtml, createHtmlReaders } = helpers;
  const { find, one, clean } = createHtmlReaders({
    hidden: (node) => tag(node, 'script') || tag(node, 'style'),
    isBlock: (node) => tag(node, 'div') || tag(node, 'p'),
  });
  /** @param {TransitionHtmlNode} node @param {string} name */
  const select = (node, name) => find(node, (child) => cls(child, name));
  /** @param {TransitionHtmlNode} node @param {string} name */
  const required = (node, name) =>
    one(node, (child) => cls(child, name), `silent-green-missing-${name}`);
  /** @param {TransitionHtmlNode} node @param {string} name */
  const text = (node, name) => select(node, name).map(clean)[0] ?? '';
  const doc = parseHtml(body);
  const timeline = one(
    doc,
    (node) => attr(node, 'id') === 'calendar-timeline',
    'silent-green-missing-timeline',
  );
  const grid = required(timeline, 'calendar-horizontal');
  const inventory = required(doc, 'container-eventnews-list');
  const headers = select(doc, 'current-month').map(clean);
  const next = select(doc, 'arrow-next');
  const labels = select(grid, 'day-int').map(clean);
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (
    headers.length !== 2 ||
    headers.some((label) => label !== `${helpers.germanMonths[month - 1]} ${year}`) ||
    next.length !== 2 ||
    next.some(
      (item) =>
        attr(
          one(item, (node) => tag(node, 'a'), 'silent-green-missing-next'),
          'href',
        ) !== `${nextPath}#timeline-anchor`,
    ) ||
    labels.length !== daysInMonth ||
    labels.some((day, i) => Number(day) !== i + 1)
  )
    throw Error('silent-green-incomplete-calendar-grid');
  const days = select(inventory, 'eventList-day');
  const markedDays = find(
    grid,
    (node) => tag(node, 'a') && (attr(node, 'href') ?? '').startsWith('#eventList-day-'),
  ).map((node) => attr(node, 'href'));
  if (
    markedDays.length !== days.length ||
    new Set(markedDays).size !== days.length ||
    days.some((node) => !markedDays.includes(`#${attr(node, 'id')}`)) ||
    !select(inventory, 'eventList-week').length
  )
    throw Error('silent-green-incomplete-calendar-list');

  const expected = new Set(crawl.expected);
  let count = 0;
  for (const day of days) {
    const dayNumber = /^eventList-day-([1-9]\d?)$/.exec(attr(day, 'id') ?? '')?.[1];
    const cards = select(day, 'eventList-event');
    if (!dayNumber || Number(dayNumber) > daysInMonth || !cards.length)
      throw Error('silent-green-invalid-calendar-day');
    count += cards.length;
    const date = `${crawl.month}-${dayNumber.padStart(2, '0')}`;
    if (!selected(date)) continue;
    for (const [index, card] of cards.entries()) {
      const raw = text(card, 'eventList-event-date');
      const expectedRaw = `${weekdays[new Date(date).getUTCDay()]} ${date.slice(-2)}.${date.slice(5, 7)}.`;
      const heading = select(card, 'eventList-event-title')[0];
      const title = heading ? (find(heading, (node) => tag(node, 'h3')).map(clean)[0] ?? '') : '';
      const anchor = heading && find(heading, (node) => tag(node, 'a'))[0];
      const href = anchor ? attr(anchor, 'href') : undefined;
      const event = href ? detail(href) : null;
      if (event) expected.delete(`${date}|${event.slug}`);
      const location = text(card, 'eventList-event-location');
      const room = Object.entries(rooms).find(([label]) => label === location)?.[1] ?? null;
      const notice =
        [title, ...(heading ? find(heading, (node) => tag(node, 'p')).map(clean) : [])].find(
          (label) =>
            /^(?:abgesagt|cancelled|canceled|verschoben|postponed|verlegt|relocated)\b/i.test(
              label,
            ),
        ) ?? null;
      if (location && !room) throw Error('silent-green-unregistered-explicit-room');
      // Don't treat the venue default as a verified destination for an unresolved move.
      if (/^(?:verlegt|relocated)\b/i.test(notice ?? '') && !room)
        throw Error('silent-green-unresolved-relocation');
      const rawTimeText = text(card, 'eventList-event-starttime') || null;
      const tickets = select(card, 'btn-tickets')
        .map((node) => attr(node, 'href') ?? '')
        .filter(Boolean);
      page.rows.push({
        title,
        locator: `eventList-day-${dayNumber}:card-${index + 1}`,
        room,
        noticeText: notice,
        rawDateText: raw,
        show: { date: raw === expectedRaw ? date : '', time: rawTimeText, rawTimeText },
        nativeId: event ? `${event.slug}:${date}` : null,
        eventUrl: event?.url ?? (href === undefined ? null : 'about:invalid'),
        detailUrl: event?.url ?? null,
        ticketUrls: tickets,
      });
    }
  }
  if (
    count !== select(inventory, 'eventList-event').length ||
    [...expected].some((key) => key.slice(0, 7) <= crawl.month)
  )
    throw Error('silent-green-sitemap-calendar-mismatch');
  crawl.expected = [...expected];
  crawl.emitted += page.rows.length;
  crawl.emptyMonths = count || expected.size ? 0 : crawl.emptyMonths + 1;
  page.evidenceLocator = `calendar:${crawl.month}`;
  if ((to && nextDate.toISOString().slice(0, 10) > to) || crawl.emptyMonths === 2) {
    page.emptyEvidence = crawl.emitted === 0;
    page.termination = page.emptyEvidence ? 'explicit-empty' : 'source-end';
    return { state: null, page };
  }
  crawl.month = nextDate.toISOString().slice(0, 7);
  follow(origin + nextPath, 'month');
  return { state: crawl, page };
}
