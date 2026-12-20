const meetup = 'https://www.meetup.com/berlinexpatevents/events/';
const groupId = '36562693';
const organizerId = '52798408723';
const eventbrite =
  'https://www.eventbrite.de/api/organizer-profile/organizers/52798408723/events-from-date/';
const room = 'location:oblomov';
const pageSize = 20;
const berlin = 'Europe/Berlin';
const namePattern = /^oblomov(?:\s+kreuzk(?:oe|ö)lln)?$/i;
const addressPattern = /^lenaustra(?:ße|sse)\s+7(?:,|$)/i;

/** @param {unknown} value @returns {Record<string, unknown>} */
function record(value) {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? /** @type {Record<string, unknown>} */ (value)
    : {};
}

/** @param {unknown} value */
function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/** @param {string} date */
function validDate(date) {
  const stamp = Date.parse(date);
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(date) &&
    Number.isFinite(stamp) &&
    new Date(stamp).toISOString().slice(0, 10) === date
  );
}

/** @param {string} stamp */
function berlinDay(stamp) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: berlin }).format(Date.parse(stamp));
}

/** @param {string} date @param {string} from @param {string | null} to */
function outside(date, from, to) {
  return validDate(date) && (date < from || (to !== null && date > to));
}

/** @param {string} name @param {string} address */
function outsideVenue(name, address) {
  return (name && !namePattern.test(name)) || (address && !addressPattern.test(address));
}

/** @param {string} start */
function meetupUrl(start) {
  return `${meetup}?type=upcoming&startDate=${start}`;
}

/** @param {string} from @param {number} page */
function eventbriteUrl(from, page) {
  return `${eventbrite}?from_date=${from}&page=${page}&page_size=${pageSize}&order_by=start_asc&include_started=true`;
}

/** @param {string} date @param {string} clock @param {string} title */
function matchKey(date, clock, title) {
  return `${date} ${clock.slice(0, 5)} ${title.replace(/\s+\d{2}\.\d{2}\.\d{2,4}$/, '').toLowerCase()}`;
}

/** @param {Record<string, unknown>} group @param {'ASC' | 'DESC'} sort @param {string} start */
function meetupInventory(group, sort, start) {
  const keys = Object.keys(group).filter(
    (key) => key.startsWith('events({') && key.includes(`"sort":"${sort}"`),
  );
  const [key] = keys;
  if (!key || keys.length !== 1) throw Error('oblomov-meetup-inventory');
  const args = record(JSON.parse(key.slice(7, -1)));
  const filter = record(args.filter);
  const cutoff = text(sort === 'ASC' ? filter.afterDateTime : filter.beforeDateTime);
  const cap = sort === 'ASC' ? 30 : 10;
  const inventory = record(group[key]);
  const more = record(inventory.pageInfo).hasNextPage;
  const { edges, totalCount: total } = inventory;
  const statuses = filter.status;
  if (
    args.first !== cap ||
    !Number.isFinite(Date.parse(cutoff)) ||
    (start && berlinDay(cutoff) !== start) ||
    (start && !/T(?:22|23):00:00\.000Z$/.test(cutoff)) ||
    !Array.isArray(statuses) ||
    statuses.length !== 3 ||
    !['ACTIVE', 'PAST', 'CANCELLED'].every((status) => statuses.includes(status)) ||
    typeof more !== 'boolean' ||
    typeof total !== 'number' ||
    !Number.isSafeInteger(total) ||
    !Array.isArray(edges) ||
    edges.length !== Math.min(cap, total) ||
    more !== total > cap
  )
    throw Error('oblomov-meetup-pagination');
  return { edges, more, total };
}

/** @param {TransitionInput['response']} response @param {string} start */
function meetupPage(response, start) {
  if (
    !/^text\/html\b/i.test(response.contentType ?? '') ||
    response.url !== (start ? meetupUrl(start) : meetup)
  )
    throw Error('oblomov-meetup-representation');
  const script = /<script\b[^>]*\bid="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/.exec(response.body);
  if (!script?.[1]) throw Error('oblomov-meetup-hydration');
  const payload = record(JSON.parse(script[1]));
  const query = record(payload.query);
  const cache = record(record(record(payload.props).pageProps).__APOLLO_STATE__);
  const group = record(cache[`Group:${groupId}`]);
  if (
    query.slug !== 'berlinexpatevents' ||
    text(query.startDate) !== start ||
    (start && query.type !== 'upcoming') ||
    group.id !== groupId ||
    group.timezone !== berlin ||
    group.urlname !== query.slug
  )
    throw Error('oblomov-meetup-organizer');
  return {
    cache,
    upcoming: meetupInventory(group, 'ASC', start),
    past: start ? null : meetupInventory(group, 'DESC', ''),
  };
}

/** @param {unknown[]} edges @param {Record<string, unknown>} cache @param {1|-1} direction */
function meetupEvents(edges, cache, direction) {
  let previous = direction === 1 ? -Infinity : Infinity;
  const ids = new Set();
  return edges.map((edge) => {
    const ref = record(record(edge).node).__ref;
    const event = typeof ref === 'string' ? record(cache[ref]) : {};
    const id = text(event.id);
    const stamp = text(event.dateTime);
    const time = Date.parse(stamp);
    if (
      !/^[a-z0-9]+$/i.test(id) ||
      ref !== `Event:${id}` ||
      ids.has(id) ||
      record(event.group).__ref !== `Group:${groupId}`
    )
      throw Error('oblomov-meetup-event-identity');
    // Unparseable clocks are passed to the field gate; they cannot be used as page boundaries.
    if (Number.isFinite(time)) {
      if (direction * time < direction * previous) throw Error('oblomov-meetup-order');
      previous = time;
    }
    ids.add(id);
    return {
      event,
      id,
      stamp,
      date:
        Number.isFinite(time) &&
        validDate(stamp.slice(0, 10)) &&
        /(?:Z|[+-]\d{2}:\d{2})$/.test(stamp)
          ? berlinDay(stamp)
          : '',
    };
  });
}

/** @param {TransitionInput} input @param {TransitionHelpers} helpers @returns {TransitionResult} */
export function transition(input, helpers) {
  const {
    response,
    context: { kind, scope, referenceTime },
  } = input;
  if (kind !== 'page' || scope.kind !== 'date-bounded') throw Error('oblomov-upcoming-scope');
  const today = berlinDay(referenceTime);
  const from = scope.from ?? today;
  if (from < today) throw Error('oblomov-no-backfill');
  const prior = record(input.state);
  /** @type {Map<string, string>} */
  const meetupKeys = new Map(Array.isArray(prior.meetupKeys) ? prior.meetupKeys : []);
  /** @type {Set<string>} */
  const ids = new Set(Array.isArray(prior.ids) ? prior.ids : []);
  /** @type {RowFact[]} */
  const rows = [];
  const verified = { hydrationMatched: true, scopeProven: true, locationIds: [room] };
  const next = (/** @type {string} */ url, /** @type {'html'|'json'} */ representation) => [
    { url, kind: /** @type {const} */ ('page'), representation, reason: null },
  ];
  if (typeof prior.page !== 'number') {
    const start = text(prior.start);
    const { cache, upcoming, past } = meetupPage(response, start);
    const future = meetupEvents(upcoming.edges, cache, 1);
    const earlier = past ? meetupEvents(past.edges, cache, -1) : [];
    if (past?.more && (!earlier.at(-1)?.date || text(earlier.at(-1)?.date) >= from))
      throw Error('oblomov-meetup-same-day-past-truncated');
    // The inclusive date filter must re-show the last occurrence of the previous window.
    if (start && !future.some(({ id }) => id === prior.boundaryId))
      throw Error('oblomov-meetup-missing-boundary');
    const total = start ? Number(prior.total) : upcoming.total;
    const seen = new Set(ids);
    for (const item of future) ids.add(item.id);
    for (const { event, id, stamp, date } of [...earlier, ...future]) {
      if (seen.has(id)) continue;
      seen.add(id);
      const venueRef = record(event.venue).__ref;
      const venue = typeof venueRef === 'string' ? record(cache[venueRef]) : {};
      if (event.venue != null && !venue.id) throw Error('oblomov-meetup-venue-reference');
      const name = text(venue.name);
      const address = text(venue.address);
      if (event.isOnline === true || outsideVenue(name, address) || outside(date, from, scope.to))
        continue;
      const title = helpers.cleanText(text(event.title));
      const href = text(event.eventUrl);
      const url = href === `${meetup}${id}/` ? href : null;
      const cancelled = event.status === 'CANCELLED';
      if (title && date && (url || !href)) {
        const clock = new Intl.DateTimeFormat('en-GB', {
          timeZone: berlin,
          hour: '2-digit',
          minute: '2-digit',
          hourCycle: 'h23',
        }).format(Date.parse(stamp));
        const key = matchKey(date, clock, title);
        meetupKeys.set(key, meetupKeys.has(key) ? 'ambiguous' : cancelled ? 'cancelled' : 'active');
      }
      // A listed clock can mean doors. Publish ordinary date-only facts unless a show clock is proven.
      rows.push({
        title,
        locator: `meetup-${id}`,
        nativeId: `meetup-${id}`,
        rawDateText: stamp || null,
        show: { date, time: null },
        room: name || address ? room : null,
        eventUrl: url ?? (href ? 'about:invalid' : null),
        noticeText: cancelled ? 'Abgesagt' : null,
      });
    }
    const hasRows = prior.hasRows === true || rows.length > 0;
    const last = future.at(-1);
    if (upcoming.more) {
      if (!last?.date || last.date <= start || ids.size >= total)
        throw Error('oblomov-meetup-no-progress');
      return {
        state: {
          start: last.date,
          boundaryId: last.id,
          ids: [...ids],
          total,
          meetupKeys: [...meetupKeys],
          hasRows,
        },
        page: {
          ...verified,
          rows,
          links: next(meetupUrl(last.date), 'html'),
          termination: null,
          emptyEvidence: false,
          evidenceLocator: '#__NEXT_DATA__ events',
        },
      };
    }
    if (ids.size !== total) throw Error('oblomov-meetup-incomplete');
    return {
      state: { page: 1, meetupKeys: [...meetupKeys], hasRows },
      page: {
        ...verified,
        rows,
        links: next(eventbriteUrl(from, 1), 'json'),
        termination: null,
        emptyEvidence: false,
        evidenceLocator: '#__NEXT_DATA__ events',
      },
    };
  }
  const page = prior.page;
  if (
    response.url !== eventbriteUrl(from, page) ||
    !/^application\/json\b/i.test(response.contentType ?? '')
  )
    throw Error('oblomov-eventbrite-representation');
  const data = record(JSON.parse(response.body));
  const more = data.has_more;
  if (
    data.page !== page ||
    data.page_size !== pageSize ||
    typeof more !== 'boolean' ||
    !Array.isArray(data.events) ||
    data.events.length > pageSize ||
    (more && data.events.length !== pageSize) ||
    (page > 1 && !data.events.length)
  )
    throw Error('oblomov-eventbrite-pagination');
  for (const item of data.events) {
    const event = record(item);
    const id = text(event.id);
    if (!/^\d+$/.test(id) || ids.has(id) || event.primary_organizer_id !== organizerId)
      throw Error('oblomov-eventbrite-event-identity');
    ids.add(id);
    const venue = record(event.primary_venue);
    const name = text(venue.name);
    const address = text(record(venue.address).address_1);
    const date = event.timezone === berlin ? text(event.start_date) : '';
    if (
      event.is_online_event === true ||
      outsideVenue(name, address) ||
      outside(date, from, scope.to)
    )
      continue;
    const title = helpers.cleanText(text(event.name));
    const href = text(event.url);
    const url =
      /^https:\/\/www\.eventbrite\.de\/e\/[\w%-]+$/.test(href) && href.endsWith(`-tickets-${id}`)
        ? href
        : null;
    const cancelled = event.is_cancelled === true;
    const clock = text(event.start_time);
    const key = matchKey(date, clock, title);
    const overlap = /^\d{2}:\d{2}:\d{2}$/.test(clock) && meetupKeys.get(key);
    if (overlap) {
      // Keep Meetup identity when the same slot is also released on Eventbrite.
      if (overlap !== (cancelled ? 'cancelled' : 'active'))
        throw Error('oblomov-cross-listing-conflict');
      meetupKeys.set(key, 'ambiguous');
      continue;
    }
    rows.push({
      title,
      locator: `eventbrite-${id}`,
      nativeId: `eventbrite-${id}`,
      rawDateText: date || null,
      show: { date, time: null },
      room: name || address ? room : null,
      eventUrl: url ?? (href ? 'about:invalid' : null),
      ticketUrls: url ? [url] : [],
      noticeText: cancelled ? 'Abgesagt' : null,
    });
  }
  const hasRows = prior.hasRows === true || rows.length > 0;
  return {
    state: more ? { page: page + 1, ids: [...ids], meetupKeys: [...meetupKeys], hasRows } : null,
    page: {
      ...verified,
      rows,
      links: more ? next(eventbriteUrl(from, page + 1), 'json') : [],
      termination: more ? null : hasRows ? 'source-end' : 'explicit-empty',
      emptyEvidence: !more && !hasRows,
      evidenceLocator: `eventbrite.events.page-${page}`,
    },
  };
}
