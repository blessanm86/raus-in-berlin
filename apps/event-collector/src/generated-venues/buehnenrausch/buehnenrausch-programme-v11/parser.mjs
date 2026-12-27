const eventBase = 'https://www.yesticket.org/event/de/';
const eventLink = /^https:\/\/www\.yesticket\.org\/event\/de\/[\w-]+\/?$/;
const nextLink = /(?:^|\s)next(?:\s|$)/i;
const organiserController = 'https://www.yesticket.org/framework/controller.frontend.php';

/** @param {string | undefined} value @returns {RowClock} */
function clock(value) {
  const match = /^(\d{4}-\d{2}-\d{2})(?: (\S+))?$/.exec(value ?? '');
  return { date: match?.[1] ?? '', time: match?.[2] ?? null };
}

/** @param {TransitionInput} input @param {TransitionHelpers} helpers @returns {TransitionResult} */
export function transition({ response, context: { source, scope, referenceTime } }, helpers) {
  const { url, body, contentType, safePaginationHeaders } = response;
  if (
    url !== source.entryUrls[0] ||
    !/^text\/html\b/i.test(contentType ?? '') ||
    !/<\/html>\s*$/i.test(body)
  ) throw Error('buehnenrausch-programme-response');

  const { tag, cls, attr, parseHtml, cleanText } = helpers;
  const { find, clean } = helpers.createHtmlReaders({
    hidden: (node) => tag(node, 'script') || tag(node, 'style'),
    isBlock: (node) => tag(node, 'br'),
  });
  const doc = parseHtml(body);
  if (
    /\brel\s*=\s*["']?next\b/i.test(safePaginationHeaders?.link ?? '') ||
    find(doc, (node) => nextLink.test(attr(node, 'rel') ?? '')).length
  ) throw Error('buehnenrausch-programme-continuation');

  const payloads = [...body.matchAll(/^[\t ]*const events = (\[.*\]);[\t ]*\r?$/gm)];
  if (payloads.length !== 1) throw Error('buehnenrausch-calendar-inventory');
  /** @type {{event_id: number, event_organizer_id?: number, event_location_id?: number | null,
   * location_city?: string, location_name?: string, event_name?: string, event_urlsafename?: string,
   * event_datetime?: string, event_datetime_end?: string}[]} */
  const events = JSON.parse(payloads[0]?.[1] ?? 'null');
  const lists = find(doc, (node) => tag(node, 'ul') && cls(node, 'list-group') && cls(node, 'list-view'));
  const items = lists.flatMap((list) => find(list, (node) => tag(node, 'li') && cls(node, 'list-group-item')));
  if (
    !Array.isArray(events) || !events.length || events.length !== items.length ||
    events.some((event) => !event || !Number.isSafeInteger(event.event_id) ||
      (event.event_organizer_id !== undefined && event.event_organizer_id !== 466)) ||
    new Set(events.map((event) => event.event_id)).size !== events.length
  ) throw Error('buehnenrausch-programme-inventory');

  const needsOrganiserBinding = events.some((event) => event.event_organizer_id === undefined);
  if (needsOrganiserBinding) {
    // These two organiser-scoped actions identify the page independently of the event inventories.
    for (const id of ['newsletterForm', 'waitlistForm']) {
      const forms = find(doc, (node) => tag(node, 'form') && attr(node, 'id') === id);
      const form = forms[0];
      if (forms.length !== 1 || !form || attr(form, 'action') !== organiserController)
        throw Error('buehnenrausch-organiser-binding');
      const ids = find(form, (node) => tag(node, 'input') && attr(node, 'name') === 'organizer_id');
      const input = ids[0];
      if (ids.length !== 1 || !input || attr(input, 'type') !== 'hidden' || attr(input, 'value') !== '466')
        throw Error('buehnenrausch-organiser-binding');
    }
  }

  /** @type {Map<string, string | null>} */
  const notices = new Map();
  for (const item of items) {
    const links = find(item, (node) => tag(node, 'a') && eventLink.test(attr(node, 'href') ?? ''));
    const link = links[0];
    const href = link && attr(link, 'href')?.replace(/\/$/, '');
    if (needsOrganiserBinding && (!href ||
      links.some((node) => attr(node, 'href')?.replace(/\/$/, '') !== href)))
      throw Error('buehnenrausch-programme-inventory');
    if (!href) continue;
    if (notices.has(href)) throw Error('buehnenrausch-programme-inventory');
    const text = find(item, (node) => cls(node, 'badge-danger')).map(clean)
      .filter((value) => value && value !== 'Bestseller').join(' · ');
    notices.set(href, text || null);
  }
  const calendarLinks = new Set(events.flatMap(({ event_urlsafename: slug }) =>
    slug && /^[\w-]+$/.test(slug) ? [eventBase + slug] : [],
  ));
  if ((needsOrganiserBinding && calendarLinks.size !== events.length) ||
    notices.size !== calendarLinks.size || [...notices.keys()].some((href) => !calendarLinks.has(href)))
    throw Error('buehnenrausch-programme-inventory');

  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(Date.parse(referenceTime));
  /** @type {RowFact[]} */
  const rows = [];
  for (const event of events) {
    if (event.location_city && event.location_city !== 'Berlin') continue;
    if (event.event_location_id != null && event.event_location_id !== 579) continue;
    if (event.location_name && event.location_name !== 'BühnenRausch') continue;
    const show = clock(event.event_datetime);
    const date = new Date(show.date);
    if (Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === show.date && (
      show.date < today || (scope.kind === 'date-bounded' &&
        ((scope.from && show.date < scope.from) || (scope.to && show.date > scope.to)))
    )) continue;
    const slug = event.event_urlsafename;
    const href = slug && /^[\w-]+$/.test(slug) ? eventBase + slug : null;
    rows.push({
      title: cleanText(event.event_name ?? ''),
      locator: `calendar event ${event.event_id}`,
      nativeId: String(event.event_id),
      show,
      end: event.event_datetime_end ? clock(event.event_datetime_end) : null,
      room: event.event_location_id === 579 ? 'location:buehnenrausch' : null,
      eventUrl: href ?? (slug ? 'about:invalid' : null),
      ticketUrls: href ? [href] : [],
      noticeText: href ? notices.get(href) ?? null : null,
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
      evidenceLocator: 'YesTicket calendar and programme lists',
      locationIds: [...source.servedLocationIds],
    },
  };
}
