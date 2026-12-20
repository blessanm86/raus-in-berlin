/** @param {TransitionInput} input @param {TransitionHelpers} helpers @returns {TransitionResult} */
export function transition(input, helpers) {
  const { attr, cls, tag } = helpers;
  const fail = (/** @type {string} */ code) => {
    throw new Error(code);
  };
  const { find, one, clean } = helpers.createHtmlReaders({
    hidden: (node) =>
      attr(node, 'hidden') !== undefined ||
      attr(node, 'aria-hidden') === 'true' ||
      /display\s*:\s*none|visibility\s*:\s*hidden/i.test(attr(node, 'style') ?? ''),
    isBlock: (node) => tag(node, 'div'),
    fail,
  });
  /** @param {unknown} value @param {string} code @returns {Record<string, unknown>} */
  const record = (value, code) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return fail(code);
    return /** @type {Record<string, unknown>} */ (value);
  };
  /** @param {string} month */
  const nextMonth = (month) =>
    month.endsWith('-12')
      ? `${Number(month.slice(0, 4)) + 1}-01`
      : `${month.slice(0, 5)}${String(Number(month.slice(5)) + 1).padStart(2, '0')}`;
  const monthPattern = /^\d{4}-(?:0[1-9]|1[0-2])$/;
  const berlin = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Europe/Berlin',
    dateStyle: 'short',
    timeStyle: 'short',
  });
  const { body, url, contentType } = input.response;
  const { source, scope, referenceTime } = input.context;
  const root = source.venuePageUrl;
  const isRoot = url === root;
  const target = isRoot ? null : url.slice(root.length + '?part='.length);
  if (
    !/^text\/html\b/i.test(contentType ?? '') ||
    (!isRoot && (!target || !monthPattern.test(target) || url !== `${root}?part=${target}`)) ||
    !/<\/body>\s*<\/html>\s*$/i.test(body)
  )
    fail('maschinenhaus-programme-representation');
  const programmePath = '/de/calendar';
  const doc = helpers.parseHtml(body);
  const stateScript = one(
    doc,
    (node) => tag(node, 'script') && attr(node, 'id') === 'serverApp-state',
    'maschinenhaus-state-script',
  );
  const escapes = { '&a;': '&', '&q;': '"', '&s;': "'", '&l;': '<', '&g;': '>' };
  const state = record(
    JSON.parse(
      helpers
        .rawNodeText(stateScript)
        .replace(/&[aqslg];/g, (escape) => escapes[/** @type {keyof typeof escapes} */ (escape)]),
    ),
    'maschinenhaus-state',
  );
  const programme = one(
    doc,
    (node) => cls(node, 'partly') && cls(node, 'program'),
    'maschinenhaus-programme',
  );
  const navigation = new Set(
    find(doc, (node) => tag(node, 'a') && attr(node, 'aria-disabled') !== 'true').flatMap(
      (node) => {
        const href = attr(node, 'href') ?? '';
        const path = href.startsWith(root) ? programmePath + href.slice(root.length) : href;
        if (!path.startsWith(`${programmePath}?part=`)) return [];
        const month = path.slice(`${programmePath}?part=`.length);
        return monthPattern.test(month) ? [month] : fail('maschinenhaus-month-link');
      },
    ),
  );
  const years = [...new Set([...navigation].map((month) => Number(month.slice(0, 4))))].sort(
    (a, b) => a - b,
  );
  const expanded = years.filter(
    (year) => [...navigation].filter((month) => month.startsWith(`${year}-`)).length > 1,
  );
  if (
    years[0] !== 2002 ||
    years.some((year, index) => year !== 2002 + index) ||
    expanded.length !== 1 ||
    (target && Number(target.slice(0, 4)) !== expanded[0])
  )
    fail('maschinenhaus-year-navigation');
  const advertised = years
    .flatMap((year) =>
      Array.from({ length: 12 }, (_, index) => `${year}-${String(index + 1).padStart(2, '0')}`),
    )
    .filter((month) => month >= '2002-10');
  if (advertised.some((month) => month.startsWith(`${expanded[0]}-`) && !navigation.has(month)))
    fail('maschinenhaus-month-navigation');
  const tail = advertised.at(-1) ?? fail('maschinenhaus-year-navigation');
  const from =
    (scope.kind === 'date-bounded' && scope.from) ||
    berlin.format(new Date(referenceTime)).slice(0, 10);
  const to = scope.kind === 'date-bounded' ? scope.to : null;
  // UTC documents can fall on the preceding UTC day at Berlin midnight.
  const lower = new Date(Date.parse(`${from}T00:00:00Z`) - 86400000).toISOString().slice(0, 7);
  let remaining = advertised.filter((month) => month >= lower && (!to || month <= to.slice(0, 7)));
  if (target) {
    const prior = record(input.state, 'maschinenhaus-crawl-state');
    if (prior.tail !== tail || prior.next !== target || !remaining.includes(target))
      fail('maschinenhaus-changed-navigation');
    remaining = remaining.filter((month) => month >= target);
  }

  const queryPrefix = '/events/content$query/partly|asc|';
  /** @type {Map<string, {namespace: string, results: unknown[], nextCursor: unknown[]}>} */
  const queries = new Map();
  // The same response can carry several separately keyed exact queries, not merely sample cards.
  for (const [key, value] of Object.entries(state)) {
    const index = key.lastIndexOf(queryPrefix);
    if (index < 0) continue;
    const serialized = key.slice(index + queryPrefix.length);
    const month = /"from":"(\d{4}-\d{2})"/.exec(serialized)?.[1];
    if (
      !month ||
      !monthPattern.test(month) ||
      serialized !==
        JSON.stringify({ filter: { start: { from: month, to: nextMonth(month) } }, limit: 500 }) ||
      queries.has(month)
    )
      return fail('maschinenhaus-month-query-key');
    const query = record(value, 'maschinenhaus-month-query');
    if (!Array.isArray(query.results) || !Array.isArray(query.nextCursor))
      return fail('maschinenhaus-month-query');
    if (month > tail && query.results.length) fail(`maschinenhaus-unadvertised-query:${month}`);
    queries.set(month, {
      namespace: key.slice(0, index),
      results: query.results,
      nextCursor: query.nextCursor,
    });
  }
  if (!queries.size || (target && !queries.has(target))) fail('maschinenhaus-missing-target-query');
  const room = source.servedLocationIds[0] ?? fail('maschinenhaus-main-location');
  /** @type {RowFact[]} */
  const rows = [];
  const cards = find(programme, (node) => cls(node, 'item-link')).filter(
    (node) => find(node, (child) => cls(child, 'section-date')).length,
  );
  /** @type {Map<string, TransitionHtmlNode>} */
  const linked = new Map();
  /** @type {Set<TransitionHtmlNode>} */
  const unlinked = new Set();
  for (const card of cards) {
    const href = attr(card, 'href');
    if (!href) {
      unlinked.add(card);
      continue;
    }
    const id = /^\/de\/calendar\/([\w-]+)$/.exec(href)?.[1];
    if (!id || linked.has(id)) return fail('maschinenhaus-card-link');
    linked.set(id, card);
  }
  /** @type {string[]} */
  const covered = [];
  for (const month of remaining) {
    const query = queries.get(month);
    if (!query) break;
    // Angular also caches queries beyond the rendered programme window. If a
    // preload has uncorroborated active slots, request its explicit month instead.
    if (
      month !== target &&
      !unlinked.size &&
      query.results.some((value) => {
        const row = record(value, 'maschinenhaus-query-row');
        return (
          record(row.doc, 'maschinenhaus-query-row').active === true &&
          typeof row.id === 'string' &&
          !linked.has(row.id)
        );
      })
    )
      break;
    covered.push(month);
  }
  const continuation = remaining[covered.length];
  const ids = new Set();
  const otherRooms = new Set([
    '/venues//kesselhaus',
    '/venues//soda-biergarten',
    '/venues//soda-beach-garden',
    '/venues//kulturbrauerei',
    '/venues//-NYrK265a-JZpiQIPNiP',
  ]);
  /** @param {TransitionHtmlNode} card @param {string} field */
  const fieldText = (card, field) =>
    find(card, (node) => cls(node, field))
      .map(clean)
      .filter(Boolean);
  for (const month of covered) {
    const query = queries.get(month) ?? fail('maschinenhaus-missing-target-query');
    if (query.results.length >= 500 || (!query.results.length && query.nextCursor.length))
      fail(`maschinenhaus-query-incomplete:${month}`);
    for (const value of query.results) {
      const raw = record(value, 'maschinenhaus-query-row');
      const { id } = raw;
      if (
        typeof id !== 'string' ||
        !/^[\w-]+$/.test(id) ||
        ids.has(id) ||
        raw.urlid !== `/events//${id}` ||
        raw.stamp !== 'current' ||
        typeof raw.prove !== 'string'
      )
        return fail(`maschinenhaus-query-identity:${month}`);
      ids.add(id);
      const prefix = `${query.namespace}/events//${id}`;
      const code = `maschinenhaus-revision:${id}`;
      const index = record(state[`${prefix}/copy/current`], code);
      const refs = record(index.meta, code);
      const base = record(state[`${prefix}/meta:base/${refs.base}`], code);
      const projection = record(raw.doc, code);
      if (
        index.stamp !== raw.prove ||
        typeof refs.base !== 'string' ||
        base.start !== projection.start ||
        typeof base.active !== 'boolean'
      )
        fail(code);
      if (!base.active) {
        if (projection.active === true || linked.has(id)) fail(`maschinenhaus-publication:${id}`);
        continue;
      }
      if (projection.active !== true) fail(`maschinenhaus-publication:${id}`);
      const start = base.start;
      if (
        typeof start !== 'string' ||
        !start.startsWith(`${month}-`) ||
        !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(start)
      )
        return fail(`maschinenhaus-date:${id}`);
      const instant = new Date(start);
      if (!Number.isFinite(instant.getTime()) || instant.toISOString() !== start)
        fail(`maschinenhaus-date:${id}`);
      const local = berlin.format(instant);
      const date = local.slice(0, 10),
        time = local.slice(11);
      const observed = linked.get(id);
      if (typeof base.venue === 'string' && otherRooms.has(base.venue) && observed) continue;
      const language = typeof refs.de === 'string' ? 'de' : 'en';
      const meta = record(state[`${prefix}/meta:${language}/${refs[language]}`], code);
      const title = typeof meta.title === 'string' ? clean(helpers.parseHtml(meta.title)) : '';
      if (!title) fail(`maschinenhaus-title:${id}`);
      const fits = (/** @type {TransitionHtmlNode} */ card) =>
        fieldText(card, 'title')[0] === title &&
        fieldText(card, 'day-time')[0] === time &&
        Number(fieldText(card, 'day-number')[0]) === Number(date.slice(8)) &&
        helpers.germanMonthNumber(fieldText(card, 'day-month')[0] ?? '') ===
          Number(date.slice(5, 7));
      const fallback = observed ? [] : [...unlinked].filter((card) => fits(card));
      const card = observed ?? (fallback.length === 1 ? fallback[0] : null);
      if (!card || !fits(card)) return fail(`maschinenhaus-card-mismatch:${id}`);
      if (!observed) unlinked.delete(card);
      if (
        date < from ||
        (to && date > to) ||
        (typeof base.venue === 'string' && otherRooms.has(base.venue))
      )
        continue;
      const location = fieldText(card, 'location')[0] ?? '';
      if (
        location &&
        ((base.venue === '/venues//maschinenhaus' && location !== 'Maschinenhaus') ||
          (base.venue === '/venues//kesselhaus-maschinenhaus' &&
            location !== 'Kesselhaus & Maschinenhaus'))
      )
        fail(`maschinenhaus-card-room:${id}`);
      const labels = fieldText(card, 'label');
      const subtitles = fieldText(card, 'subtitle');
      const noticeText = [
        ...new Set([
          ...labels,
          ...subtitles.filter((text) =>
            /\b(?:verlegt|verschoben|abgesagt|ausverkauft|Nachholtermin)\b/i.test(text),
          ),
          ...(base.venue === '/venues//kesselhaus-maschinenhaus' && location ? [location] : []),
        ]),
      ].join(' / ');
      const ticketUrls = Array.isArray(base.tickets)
        ? base.tickets.flatMap((ticket) =>
            typeof ticket?.url === 'string' && /^https?:\/\/[^\s/@]+(?:[/?#]|$)/i.test(ticket.url)
              ? [ticket.url]
              : [],
          )
        : [];
      const detailUrl = observed ? `${root}/${id}` : null;
      rows.push({
        title,
        locator: `month:${month}/native:${id}`,
        nativeId: id,
        room,
        rawDateText: start,
        show: { date, time, rawTimeText: time },
        eventUrl: detailUrl ?? root,
        detailUrl,
        ticketUrls,
        noticeText: noticeText || null,
      });
    }
  }
  // Rendered cards not in this proof may only belong to another exact query in this same response.
  const outside = new Set(
    [...queries]
      .filter(([month]) => !covered.includes(month))
      .flatMap(([, query]) =>
        query.results.map((row) => record(row, 'maschinenhaus-query-row').id),
      ),
  );
  if ([...linked.keys()].some((id) => !ids.has(id) && !outside.has(id)) || unlinked.size)
    fail('maschinenhaus-unaccounted-card');
  const empty = !rows.length && !continuation;
  return {
    state: continuation ? { tail, next: continuation } : null,
    page: {
      rows,
      links: continuation
        ? [
            {
              url: `${root}?part=${continuation}`,
              kind: 'month',
              representation: 'html',
              reason: null,
            },
          ]
        : [],
      termination: continuation ? null : empty ? 'explicit-empty' : 'source-end',
      emptyEvidence: empty,
      hydrationMatched: true,
      scopeProven: true,
      locationIds: [room],
      evidenceLocator: covered.length
        ? `verified-exact-queries:${covered.join(',')}`
        : `enabled-year-month-navigation:${tail}`,
    },
  };
}
