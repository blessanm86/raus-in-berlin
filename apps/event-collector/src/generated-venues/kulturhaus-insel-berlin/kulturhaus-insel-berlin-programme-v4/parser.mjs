const queryPath = /^\/page-data\/sq\/d\/\d{1,10}\.json$/;
const eventPath = /^\/kultur\/(\d{2})-(\d{2})-(\d{4})-([a-z\d]+(?:-[a-z\d]+)*)$/;
const cancellation = /^(?:[!([\s]*)(abgesagt|fällt aus|cancell?ed)\b[!):\]–—\s-]*/i;
const cancellationSuffix = /(?:\s+[-–—]\s+|\s+[(!\[]+)(abgesagt|fällt aus|cancell?ed)[!.)\]\s]*$/i;
/** @typedef {{ pending: string[], routes: string[] }} Crawl */

/** @param {TransitionInput} input @param {TransitionHelpers} helpers @returns {TransitionResult} */
export function transition(input, helpers) {
  const {
    response,
    state,
    context: { source, scope, kind, referenceTime },
  } = input;
  if (kind !== 'page' || response.safePaginationHeaders?.link)
    throw Error('insel-unexpected-continuation');

  const berlin = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Berlin',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const today = berlin.format(Date.parse(referenceTime));
  /** @param {string} date */
  const inScope = (date) =>
    date >= today &&
    (scope.kind !== 'date-bounded' ||
      ((!scope.from || date >= scope.from) && (!scope.to || date <= scope.to)));
  /** @param {string} path */
  const routeDate = (path) => {
    const match = eventPath.exec(path);
    return match ? `${match[3]}-${match[2]}-${match[1]}` : '';
  };
  /** @param {Crawl} crawl @param {string} evidenceLocator @returns {TransitionResult} */
  const continueToQuery = ({ pending, routes }, evidenceLocator) => {
    const [next, ...rest] = pending;
    if (!next) throw Error('insel-keyed-programme-missing');
    return {
      state: { pending: rest, routes, expectedPath: next },
      page: {
        rows: [],
        links: [{ url: next, kind: 'page', representation: 'json', reason: null }],
        termination: null,
        emptyEvidence: false,
        hydrationMatched: true,
        scopeProven: true,
        locationIds: [],
        evidenceLocator,
      },
    };
  };

  if (state === null) {
    if (response.url !== source.venuePageUrl || !/^text\/html\b/i.test(response.contentType ?? ''))
      throw Error('insel-homepage-representation');
    const { attr, tag, findNodes } = helpers;
    const document = helpers.parseHtml(response.body);
    if (findNodes(document, (n) => (attr(n, 'rel') ?? '').split(/\s+/).includes('next')).length)
      throw Error('insel-unexpected-continuation');
    const pending = [
      ...new Set(
        findNodes(
          document,
          (n) => tag(n, 'link') && attr(n, 'rel') === 'preload' && attr(n, 'as') === 'fetch',
        )
          .map((n) => attr(n, 'href') ?? '')
          .filter((path) => queryPath.test(path)),
      ),
    ];
    const cards = findNodes(
      document,
      (n) =>
        tag(n, 'a') &&
        (attr(n, 'class') ?? '')
          .split(/\s+/)
          .some((name) => name.startsWith('EventCard__Container-')),
    );
    const paths = cards.map((n) => attr(n, 'href') ?? '');
    if (!paths.length || paths.some((path) => !eventPath.test(path)) || pending.length > 8)
      throw Error('insel-homepage-inventory');
    return continueToQuery(
      { pending, routes: [...new Set(paths.filter((path) => inScope(routeDate(path))))] },
      'link[rel=preload][as=fetch]',
    );
  }

  const crawl = /** @type {Crawl & { expectedPath: string }} */ (state);
  if (
    response.url !== source.venuePageUrl.slice(0, -1) + crawl.expectedPath ||
    !/^application\/json\b/i.test(response.contentType ?? '')
  )
    throw Error('insel-static-query-representation');
  /** @type {{ data?: { allDatoCmsEvent?: { edges?: { node?: { originalId?: unknown, slug?: unknown, time?: unknown, name?: unknown } }[], pageInfo?: { hasNextPage?: unknown } } } }} */
  const payload = JSON.parse(response.body);
  const data = payload?.data;
  if (!data || typeof data !== 'object' || Array.isArray(data) || !Object.keys(data).length)
    throw Error('insel-static-query-envelope');
  const inventory = data.allDatoCmsEvent;
  if (!inventory) return continueToQuery(crawl, '$.data');
  if (inventory.pageInfo?.hasNextPage) throw Error('insel-unexpected-continuation');
  const edges = inventory.edges;
  if (
    !Array.isArray(edges) ||
    !edges.length ||
    edges.some((edge) => !edge?.node || typeof edge.node !== 'object')
  )
    throw Error('insel-event-inventory');
  // The site also preloads a date/type summary with no occurrence IDs or routes.
  if (!edges.some(({ node }) => node && ('originalId' in node || 'slug' in node)))
    return continueToQuery(crawl, '$.data.allDatoCmsEvent');

  const remainingRoutes = new Set(crawl.routes);
  const ids = new Set();
  /** @type {RowFact[]} */
  const rows = [];
  for (const [index, { node }] of edges.entries()) {
    const rawTime = typeof node?.time === 'string' ? node.time : '';
    const stamp = Date.parse(rawTime);
    const date =
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+0[12]:00$/.test(rawTime) &&
      Number.isFinite(stamp) &&
      berlin.format(stamp) === rawTime.slice(0, 10)
        ? rawTime.slice(0, 10)
        : '';
    if (date && !inScope(date)) continue;
    const nativeId = typeof node?.originalId === 'string' ? node.originalId.trim() : '';
    if (!nativeId || ids.has(nativeId)) throw Error('insel-occurrence-id');
    ids.add(nativeId);

    const originalTitle = typeof node?.name === 'string' ? node.name.trim() : '';
    const cancelled = cancellation.test(originalTitle) || cancellationSuffix.test(originalTitle);
    const moved = /^[!\s]*(?:verlegt|verschoben (?:in|nach)|relocated)\b/i.test(originalTitle);
    if (moved && date) throw Error('insel-unresolved-relocation');
    const otherNotice = /^[!\s]*(verschoben|postponed|ausverkauft|sold out)\b/i.exec(
      originalTitle,
    )?.[1];
    const title = cancelled
      ? originalTitle.replace(cancellation, '').replace(cancellationSuffix, '').trim()
      : originalTitle;
    const rawSlug = typeof node?.slug === 'string' ? node.slug : '';
    const slug = rawSlug.replace(/^(?:ausverkauft|abgesagt|fallt-aus|cancell?ed)-/, '');
    const onDate = crawl.routes.filter((path) => routeDate(path) === date);
    const exact = onDate.find((path) => eventPath.exec(path)?.[4] === rawSlug);
    // Gatsby keeps some older routes after a status edit and truncates long slugs.
    const related = slug
      ? onDate.filter((path) => {
          const routeSlug = eventPath.exec(path)?.[4] ?? '';
          return routeSlug === slug || (routeSlug.length >= 50 && slug.startsWith(`${routeSlug}-`));
        })
      : [];
    const publishedRoute = exact ?? (related.length === 1 ? related[0] : undefined);
    if (publishedRoute && !remainingRoutes.delete(publishedRoute))
      throw Error('insel-shared-occurrence-route');
    rows.push({
      title,
      nativeId,
      locator: `$.data.allDatoCmsEvent.edges[${index}]`,
      show: { date, time: null },
      rawDateText: rawTime || null,
      eventUrl: publishedRoute ?? (node?.slug == null || node.slug === '' ? null : 'about:invalid'),
      noticeText: cancelled
        ? `Abgesagt: ${originalTitle}`
        : otherNotice
          ? `${otherNotice}: ${originalTitle}`
          : null,
    });
  }
  if (remainingRoutes.size) throw Error('insel-unmatched-homepage-occurrence');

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
      evidenceLocator: '$.data.allDatoCmsEvent.edges',
    },
  };
}
