const publicOrigin = 'https://festsaal-kreuzberg.de';
const main = 'location:festsaal-kreuzberg';
const indexUrl = 'https://admin.festsaal-kreuzberg.de/api/v2/programm-months/';
const pageUrl = 'https://admin.festsaal-kreuzberg.de/api/v2/pages/?type=home.EventPage&fields=status,date,changed_date,start,changed_start,doors,changed_doors,location,moved,ticket,new_location,changed_text&limit=999&locale=de';

/** @param {string} month */
function monthUrl(month) {
  return `${pageUrl}&month=${Number(month.slice(5))}&year=${month.slice(0, 4)}`;
}

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function object(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** @param {unknown} value */
function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/** @param {TransitionInput} input @param {TransitionHelpers} helpers @returns {TransitionResult} */
export function transition(input, helpers) {
  const { response, context: { source, scope, kind } } = input;
  if (!/^application\/json\b/i.test(response.contentType ?? '') ||
      /rel\s*=\s*"?next\b/i.test(response.safePaginationHeaders?.link ?? ''))
    throw Error('festsaal-programme-representation');

  /** @type {unknown} */
  const body = JSON.parse(response.body);
  const start = scope.kind === 'date-bounded' ? scope.from : null;
  const end = scope.kind === 'date-bounded' ? scope.to : null;
  /** @type {string[]} */
  let pending;
  /** @type {RowFact[]} */
  const rows = [];
  let hasRows = false;
  let evidenceLocator = 'programm-months';
  if (kind === 'page' && response.url === indexUrl) {
    if (!Array.isArray(body)) throw Error('festsaal-month-index');
    const months = body.map((/** @type {unknown} */ item) => {
      const [, month, year] = /^(0[1-9]|1[0-2])\.(\d{4})$/.exec(object(item) ? text(item.date) : '') ?? [];
      if (!month || !year) throw Error('festsaal-month-index');
      return `${year}-${month}`;
    });
    if (new Set(months).size !== months.length) throw Error('festsaal-month-index');
    pending = months.sort().filter((month) =>
      (!start || month >= start.slice(0, 7)) && (!end || month <= end.slice(0, 7)));
    if (pending.length >= source.maxRequests) throw Error('festsaal-month-limit');
  } else {
    const state = /** @type {{pending: string[], hasRows: boolean}} */ (input.state);
    const month = state?.pending[0];
    if (kind !== 'month' || !month || response.url !== monthUrl(month) || !object(body) ||
        !object(body.meta) || !Array.isArray(body.items) || body.meta.total_count !== body.items.length ||
        body.meta.next != null || body.next != null)
      throw Error('festsaal-month-inventory');
    evidenceLocator = `items:${month}`;
    pending = state.pending.slice(1);
    for (const [index, item] of body.items.entries()) {
      if (!object(item) || !object(item.meta) || item.meta.type !== 'home.EventPage')
        throw Error('festsaal-event-shape');
      const id = typeof item.id === 'number' && Number.isSafeInteger(item.id) && item.id > 0 ? String(item.id) : null;
      const changed = item.status === 'moved_date' && item.moved === true;
      const rawDate = text(changed ? item.changed_date : item.date);
      const parsedDate = new Date(rawDate);
      const date = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) && Number.isFinite(parsedDate.getTime()) &&
        parsedDate.toISOString().slice(0, 10) === rawDate ? rawDate : '';
      if (date && date.slice(0, 7) !== month) throw Error('festsaal-event-month-mismatch');
      if (date && ((start && date < start) || (end && date > end))) continue;

      // Stale changed_text on a status-null row is not a published cancellation.
      // A precise destination still takes precedence over its old room field.
      const custom = helpers.cleanText(text(item.changed_text));
      const destination = /^Diese Veranstaltung findet (?:im|in der|in den|in) (.+?) statt\b/i.exec(custom)?.[1];
      const relocated = text(item.new_location) || destination || '';
      const listedRoom = object(item.location) ? text(item.location.title) : '';
      const label = relocated || listedRoom;
      let room = /^(?:Festsaal|Festsaal Kreuzberg)$/i.test(label) ? main : null;
      if (id === '921' && date === '2027-04-30') {
        const expectedTicket = /^https:\/\/(?:www\.)?tixforgigs\.com\/event\/77315\/?$/i.test(text(item.ticket));
        const exactTransfer = item.status === 'transferred' && text(item.new_location) === 'Huxleys' &&
          (!custom || custom === 'Diese Veranstaltung findet im Huxleys statt!') &&
          item.moved === false && !text(item.changed_date) &&
          text(item.url) === '/de/programm/nichtseattle/' && expectedTicket &&
          /^(?:Festsaal|Festsaal Kreuzberg)$/i.test(listedRoom);
        if (exactTransfer) room = 'location:festsaal-offsite-huxleys';
        else if (relocated || item.status === 'transferred' || !room)
          throw Error('festsaal-unresolved-transfer-921');
      }
      const relocation = !!relocated || item.status === 'transferred';
      const target = text(item.changed_date);
      const shownNotice = item.status === 'custom' ? custom : item.status === 'sold_out' ? 'Ausverkauft' :
        item.status === 'cancelled' ? 'Abgesagt' : item.status === 'moved_date' && !changed && target ?
          `Auf den ${target.split('-').reverse().join('.')} verschoben` :
          item.status === 'moved' || (item.status === 'moved_date' && !changed) ?
          'Verschoben. Termin wird noch bekannt gegeben.' : changed ? custom : '';
      // Keep off-site changes in source evidence, but do not assign an external room to Festsaal.
      // The public export excludes performances without a configured location.
      const notice = relocation ? `Verlegt${relocated ? `: ${relocated}` : ''}${custom ? ` — ${custom}` : ''}${shownNotice && shownNotice !== custom ? ` — ${shownNotice}` : ''}` : shownNotice;
      if (listedRoom && !room && !relocation) throw Error(`festsaal-unregistered-room:${id ?? index + 1}`);

      const href = text(item.url);
      const eventUrl = /^\/de\/programm\/[\w-](?:[\w.-]|%[a-f\d]{2})*\/$/iu.test(href) ? publicOrigin + href :
        item.url == null || item.url === '' ? null : 'about:invalid';
      const startTime = text((changed ? item.changed_start : null) ?? item.start);
      const doors = text((changed ? item.changed_doors : null) ?? item.doors);
      const ticket = text(item.ticket);
      rows.push({
        locator: id ? `event:${id}` : `row:${month}:${index + 1}`,
        title: text(item.title),
        nativeId: id,
        eventUrl,
        room: item.status === 'transferred' && !relocated ? null : room,
        rawDateText: rawDate || null,
        show: { date, time: item.status === 'cancelled' ? null : startTime || null },
        ...(doors && item.status !== 'cancelled' && { doors: { date, time: doors } }),
        noticeText: notice || null,
        ...(ticket && { ticketUrls: [ticket] }),
      });
    }
    hasRows = state.hasRows || rows.length > 0;
  }
  const next = pending[0];
  const emptyEvidence = !next && !hasRows;
  return {
    state: { pending, hasRows },
    page: {
      rows,
      links: next ? [{ url: monthUrl(next), kind: 'month', representation: 'json', reason: null }] : [],
      emptyEvidence,
      termination: next ? null : emptyEvidence ? 'explicit-empty' : 'source-end',
      hydrationMatched: true,
      scopeProven: true,
      locationIds: [...source.servedLocationIds],
      evidenceLocator,
    },
  };
}
