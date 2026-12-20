const origin = 'https://www.downstairscomedy.shop';
const weekdays = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
const listing = '#articles_listing';

/** @param {TransitionInput} input @param {TransitionHelpers} helpers @returns {TransitionResult} */
export function transition(input, helpers) {
  const {
    response,
    context: { source, scope, referenceTime, kind },
  } = input;
  const entry = source.entryUrls[0];
  const number = response.url === entry ? 1 : Number(response.url.slice((entry + '&page=').length));
  if (
    kind !== 'page' ||
    !Number.isSafeInteger(number) ||
    number < 1 ||
    response.url !== (number === 1 ? entry : `${entry}&page=${number}`) ||
    !/^text\/html\b/i.test(response.contentType ?? '') ||
    !/<\/html\s*>\s*$/i.test(response.body) ||
    /rel\s*=\s*"?next\b/i.test(response.safePaginationHeaders?.link ?? '')
  )
    throw Error('downstairs-catalogue-response');

  const { attr, tag, cls } = helpers;
  const { find, one, clean } = helpers.createHtmlReaders({
    hidden: () => false,
    isBlock: (n) => tag(n, 'br'),
  });
  const doc = helpers.parseHtml(response.body);
  const frame = one(
    doc,
    (n) => tag(n, 'turbo-frame') && attr(n, 'id') === 'articles',
    'downstairs-catalogue-missing',
  );
  const inventory = one(
    frame,
    (n) => attr(n, 'id') === 'articles_listing',
    'downstairs-inventory-missing',
  );
  const cards = (inventory.children ?? []).filter((n) => tag(n, 'div'));
  const explicitEmpty =
    number === 1 && cards.length === 1 && clean(inventory) === 'Keine Ergebnisse';
  if (!cards.length) throw Error('downstairs-inventory-incomplete');
  const [pager, extraPager] = find(frame, (n) => attr(n, 'id') === 'articles_pagy');
  if (extraPager) throw Error('downstairs-ambiguous-pager');
  /** @type {TransitionPage['links']} */
  const links = [];
  if (pager) {
    const form = one(pager, (n) => tag(n, 'form'), 'downstairs-pager-form');
    const next = one(
      form,
      (n) => tag(n, 'input') && attr(n, 'name') === 'page',
      'downstairs-pager-number',
    );
    const value = attr(next, 'value');
    if (
      attr(form, 'action') !== '/catalog/articles.turbo_stream' ||
      (explicitEmpty ? !!value : value !== String(number + 1))
    )
      throw Error('downstairs-unverified-next-page');
    if (!explicitEmpty)
      links.push({
        url: `${entry}&page=${number + 1}`,
        kind: 'page',
        representation: 'html',
        reason: null,
      });
  }

  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(
    Date.parse(referenceTime),
  );
  const year = Number(today.slice(0, 4));
  const nextYear = `${year + 1}${today.slice(4)}`;
  /** @param {string} day @param {string} month @param {string} year */
  const berlinDate = (day, month, year) => {
    const date = helpers.dateFromParts(day, month, year);
    const parsed = new Date(date);
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date
      ? date
      : '';
  };
  /** @type {RowFact[]} */
  const rows = [];
  if (!explicitEmpty)
    for (const card of cards) {
      const id = attr(card, 'id') ?? '';
      if (/^articles_(?:package|product)_\d+$/.test(id)) continue;
      const nativeId = /^articles_ticket_(\d+)$/.exec(id)?.[1];
      if (!nativeId) throw Error('downstairs-unrecognized-catalogue-card');
      const row = one(card, (n) => cls(n, 'ds-event-row'), 'downstairs-ticket-row-missing');
      /** @param {string} name */
      const field = (name) => {
        const [value, duplicate] = find(row, (n) => cls(n, name));
        if (duplicate) throw Error('downstairs-duplicate-row-field');
        return value ? clean(value) : '';
      };
      const advertised = attr(row, 'data-clickable-href-value');
      const path = advertised?.startsWith(origin + '/')
        ? advertised.slice(origin.length)
        : advertised;
      const match = /^\/catalog\/tickets\/(\d+)-[^/\s?#]+$/.exec(path ?? '');
      const url = match?.[1] === nativeId ? `${origin}${path}` : null;
      const weekday = field('ds-datetile__dow');
      const day = field('ds-datetile__day');
      const monthLabel = field('ds-datetile__mon');
      const month = String(helpers.germanMonthNumber(monthLabel, true)).padStart(2, '0');
      const suffix = url && /-am-(\d{2})-(\d{2})-(\d{4})$/.exec(url);
      let date = '';
      if (suffix) {
        if (suffix[1] === day && suffix[2] === month)
          date = berlinDate(day, month, suffix[3] ?? '');
      } else {
        const first = berlinDate(day, month, String(year));
        const next = berlinDate(day, month, String(year + 1));
        date = first && first >= today ? first : next && next < nextYear ? next : '';
      }
      if (date && weekday && weekdays[new Date(date).getUTCDay()] !== weekday) date = '';
      if (
        date &&
        (date < today ||
          (scope.kind === 'date-bounded' &&
            ((scope.from && date < scope.from) || (scope.to && date > scope.to))))
      )
        continue;

      const venue = field('ds-event-row__meta');
      const notice = field('ds-status');
      const room = /^Downstairs Comedy Club(?: · Berlin)?$/.test(venue)
        ? source.servedLocationIds[0]
        : null;
      if (venue && !room && !/^(?:verlegt|relocated)\b/i.test(notice))
        throw Error('downstairs-unregistered-room');
      const rawTime = field('ds-timechip');
      const time = /^(\d{2}:\d{2}) Uhr$/.exec(rawTime)?.[1] ?? null;
      const ticket = url && find(row, (n) => tag(n, 'a') && attr(n, 'href') === path).length > 0;
      rows.push({
        locator: `#${id}`,
        nativeId,
        title: field('ds-event-row__title'),
        show: { date, time, rawTimeText: rawTime || null },
        rawDateText: [weekday, day, monthLabel].filter(Boolean).join(' ') || null,
        room: room ?? null,
        noticeText: notice && notice !== 'Verfügbar' ? notice : null,
        eventUrl: url ?? (advertised ? 'about:invalid' : null),
        ticketUrls: ticket && url ? [url] : [],
      });
    }
  return {
    state: null,
    page: {
      rows,
      links,
      emptyEvidence: explicitEmpty,
      termination: links.length ? null : explicitEmpty ? 'explicit-empty' : 'source-end',
      hydrationMatched: true,
      scopeProven: true,
      locationIds: [...source.servedLocationIds],
      evidenceLocator: listing,
    },
  };
}
