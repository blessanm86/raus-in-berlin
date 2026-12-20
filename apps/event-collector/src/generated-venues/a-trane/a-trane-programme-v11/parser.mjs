const programme = 'https://a-trane.de/programm/';
const inventory = '.ajde_evcal_calendar .eventon_events_list.sep_months';

/** @param {TransitionInput} input @param {TransitionHelpers} helpers @returns {TransitionResult} */
export function transition(input, helpers) {
  const { attr, cls, tag, dateFromParts, parseHtml, rawNodeText } = helpers;
  const {
    response,
    context: { kind, scope, source },
  } = input;
  if (
    kind !== 'page' ||
    response.url !== programme ||
    !/^text\/html(?:;|$)/i.test(response.contentType ?? '') ||
    !/<\/html\s*>(?:\s|<!--[\s\S]*?-->)*$/i.test(response.body)
  ) {
    throw Error('a-trane-representation');
  }
  const root = parseHtml(response.body);
  const html = helpers.createHtmlReaders({
    hidden: (node) => tag(node, 'script') || tag(node, 'style'),
    isBlock: (node) => tag(node, 'br'),
  });
  if (
    /;\s*rel\s*=\s*(?:"(?:[^"\s]+\s+)*next(?:\s+[^"\s]+)*"|next(?=\s*(?:[;,]|$)))/i.test(
      response.safePaginationHeaders?.link ?? '',
    ) ||
    html.find(root, (node) => (attr(node, 'rel') ?? '').split(/\s+/).includes('next')).length
  ) {
    throw Error('a-trane-unresolved-continuation');
  }

  /** @type {RowFact[]} */
  const rows = [];
  const offsets = new Map();
  for (const calendar of html.find(root, (node) => cls(node, 'ajde_evcal_calendar'))) {
    const [settings] = html.find(calendar, (node) => cls(node, 'evo_cal_data'));
    const spec = JSON.parse(settings ? (attr(settings, 'data-sc') ?? 'null') : 'null');
    if (spec?.today === 'yes' && spec.sep_month === 'no') continue; // Today's desktop/mobile highlights.
    if (
      spec?.sep_month !== 'yes' ||
      spec.today !== 'no' ||
      spec.number_of_months !== '1' ||
      spec.event_past_future !== 'future' ||
      spec.event_type !== 'all' ||
      // The only configured exclusion audited on the programme is a 2020 lockdown stream.
      (spec.hide_event_type && spec.hide_event_type !== '242')
    ) {
      throw Error('a-trane-programme-layout');
    }
    if (
      spec.show_limit !== 'no' ||
      spec.show_limit_ajax !== 'no' ||
      html.find(calendar, (node) => cls(node, 'evoShow_more_events') || cls(node, 'evo_pagination'))
        .length
    ) {
      throw Error('a-trane-unresolved-continuation');
    }
    const offset = Number(spec.month_incre);
    const year = Number(spec.fixed_year);
    const month = Number(spec.fixed_month);
    if (
      !/^\+?\d+$/.test(spec.month_incre) ||
      !Number.isSafeInteger(offset) ||
      !Number.isInteger(year) ||
      year < 2000 ||
      !Number.isInteger(month) ||
      month < 1 ||
      month > 12
    ) {
      throw Error('a-trane-programme-month');
    }
    const monthIndex = year * 12 + month - 1;
    if (offsets.has(offset) && offsets.get(offset) !== monthIndex)
      throw Error('a-trane-programme-month');
    offsets.set(offset, monthIndex);
    const list = html.one(
      calendar,
      (node) => cls(node, 'eventon_events_list') && cls(node, 'sep_months'),
      'a-trane-programme-inventory',
    );
    const cards = html.find(
      list,
      (node) => cls(node, 'eventon_list_event') && !cls(node, 'no_events'),
    );
    const explicitEmpty =
      html.find(
        list,
        (node) =>
          tag(node, 'p') &&
          cls(node, 'no_events') &&
          html.clean(node) === 'Heute leider kein Konzert',
      ).length > 0;
    if (cards.length ? explicitEmpty : !explicitEmpty) throw Error('a-trane-programme-inventory');
    const limit = Number(spec.event_count);
    if (!Number.isSafeInteger(limit) || limit <= cards.length)
      throw Error('a-trane-unresolved-continuation');

    for (const card of cards) {
      const nativeId = attr(card, 'id');
      const embedded = html.find(
        card,
        (node) => tag(node, 'script') && attr(node, 'type') === 'application/ld+json',
        true,
      );
      if (!nativeId || !/^event_\d+_\d+$/.test(nativeId) || embedded.length !== 1 || !embedded[0]) {
        throw Error('a-trane-card-identity');
      }
      const event = JSON.parse(rawNodeText(embedded[0]));
      if (event?.['@type'] !== 'Event' || event['@id'] !== nativeId)
        throw Error('a-trane-card-identity');

      const [visibleTitle] = html.find(card, (node) => cls(node, 'evcal_event_title'));
      const title = visibleTitle
        ? html.clean(visibleTitle)
        : typeof event.name === 'string'
          ? helpers.cleanText(helpers.decodeEntities(event.name).replace(/<br\s*\/?\s*>/gi, ' '))
          : '';
      if (/\bHEUTE GESCHLOSSEN\s*[-–—]\s*TODAY CLOSED\b/i.test(title)) continue;

      const slot = /^(\d{4})-(\d{1,2})-(\d{1,2})(?=T|$)/.exec(
        typeof event.startDate === 'string' ? event.startDate : '',
      );
      const day = slot?.[1] && slot[2] && slot[3] ? dateFromParts(slot[3], slot[2], slot[1]) : '';
      const utc = new Date(day);
      const date =
        Number.isFinite(utc.getTime()) && utc.toISOString().slice(0, 10) === day ? day : '';
      if (date && utc.getUTCFullYear() * 12 + utc.getUTCMonth() !== monthIndex) {
        throw Error('a-trane-card-month');
      }
      if (
        date &&
        scope.kind === 'date-bounded' &&
        ((scope.from && date < scope.from) || (scope.to && date > scope.to))
      )
        continue;
      const [visibleClock] = html.find(card, (node) => cls(node, 'evo_tz_time'));
      const clock = visibleClock ? html.clean(visibleClock) : '';
      // EventON serializes its offset separately and can publish +1:00 even on a CEST date.
      const time = /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(clock) ? clock : null;
      const [place] = html.find(card, (node) => cls(node, 'event_location_attrs'));
      const structuredRoom =
        Array.isArray(event.location) && event.location.length === 1
          ? event.location[0]?.name
          : undefined;
      const room = place ? attr(place, 'data-location_name')?.trim() : undefined;
      if (
        (room && room !== 'A-Trane Berlin') ||
        (structuredRoom && structuredRoom !== 'A-Trane Berlin') ||
        (Array.isArray(event.location) && event.location.length > 1)
      )
        throw Error('a-trane-unregistered-room');
      const [urlNode] = html.find(
        card,
        (node) => tag(node, 'a') && attr(node, 'itemprop') === 'url',
      );
      const structuredUrl =
        typeof event.url === 'string' ? event.url.trim() : event.url == null ? '' : 'about:blank';
      const eventUrl = structuredUrl || (urlNode ? attr(urlNode, 'href')?.trim() : '');
      const [subtitle] = html.find(card, (node) => cls(node, 'evcal_event_subtitle'));
      const noticeText = [title, subtitle ? html.clean(subtitle) : ''].find((text) =>
        /^(?:ausverkauft|sold out|abgesagt|cancelled|canceled|verschoben|postponed|verlegt|relocated)\b/i.test(
          text,
        ),
      );
      rows.push({
        title,
        nativeId,
        locator: `#${nativeId}`,
        rawDateText: slot?.[0] ?? null,
        show: { date, time, rawTimeText: time },
        room: room || structuredRoom ? 'location:a-trane' : null,
        eventUrl:
          eventUrl && /^https:\/\/a-trane\.de\/Events-Directory\/[^?#\s/]+\/?$/i.test(eventUrl)
            ? eventUrl
            : eventUrl
              ? 'about:blank'
              : null,
        noticeText: noticeText ?? null,
      });
    }
  }
  const first = offsets.get(0);
  if (
    first === undefined ||
    offsets.size < 2 ||
    [...offsets].some(([offset, month]) => offset >= offsets.size || month !== first + offset)
  )
    throw Error('a-trane-programme-month');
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
      evidenceLocator: inventory,
    },
  };
}
