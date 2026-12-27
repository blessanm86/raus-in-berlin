const workshopPage = 'https://kunstfabrik-schlot.de/jazz-workshops-im-schlot/';
const months = ['Jan', 'Feb', 'Mrz', 'Apr', 'Mai', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dez'];
const weekdays = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];

/** @param {string} label @param {string} day @param {string} month @param {string} today */
function concertDate(label, day, month, today) {
  const number = /^(?:Mär|März|Mrz)$/.test(month) ? 3 : months.indexOf(month) + 1;
  if (!number || !/^\d{1,2}$/.test(day)) return '';
  const md = `${String(number).padStart(2, '0')}-${day.padStart(2, '0')}`;
  const year = Number(today.slice(0, 4)) + Number(md < today.slice(5));
  const date = `${year}-${md}`;
  const parsed = new Date(date);
  return Number.isFinite(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === date &&
    (!label || weekdays[parsed.getUTCDay()] === label)
    ? date
    : '';
}

/** @param {TransitionInput} input @param {TransitionHelpers} helpers @returns {TransitionResult} */
export function transition(input, helpers) {
  const { response, context: { kind, scope, source, referenceTime } } = input;
  const [programme, booking] = source.entryUrls;
  const isProgramme = response.url === programme;
  if (kind !== 'page' || (!isProgramme && response.url !== booking) ||
      !/^text\/html\b/i.test(response.contentType ?? '') ||
      !/<\/html\s*>\s*$/i.test(response.body) ||
      /rel\s*=\s*"?next\b/i.test(response.safePaginationHeaders?.link ?? '')) {
    throw Error('schlot-programme-representation');
  }
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(Date.parse(referenceTime));
  if (scope.kind !== 'date-bounded' || !scope.from || scope.from < today)
    throw Error('schlot-upcoming-scope-required');

  const doc = helpers.parseHtml(response.body);
  const { attr, cls, tag } = helpers;
  const { find, one, clean } = helpers.createHtmlReaders({ hidden: () => false, isBlock: (n) => tag(n, 'div') });
  const listClass = isProgramme ? 'offbeat-event-list-holder-inner' : 'payment-tickets';
  const cardClass = isProgramme ? 'edgtf-el-item' : 'event-ticket';
  const list = one(doc, (n) => cls(n, listClass), 'schlot-inventory');
  const cards = find(list, (n) => cls(n, cardClass));
  if (!cards.length || cards.length !== find(doc, (n) => cls(n, cardClass)).length ||
      find(doc, (n) => /(?:^|\s)next(?:\s|$)/i.test(attr(n, 'rel') ?? '') ||
        attr(n, 'data-next-page') !== undefined || cls(n, 'edgtf-el-load-more')).length) {
    throw Error('schlot-inventory-incomplete');
  }

  /** @type {RowFact[]} */
  const rows = [];
  const workshopDates = new Set();
  for (const [index, card] of cards.entries()) {
    /** @param {string} name */
    const field = (name) => {
      const [node, extra] = find(card, (n) => cls(n, name));
      return node && !extra ? clean(node) : '';
    };
    if (isProgramme) {
      const title = field('edgtf-el-item-title');
      // These exact day notices say the venue is closed; they are not cancelled shows.
      if (/^geschlossen\s*[-–—]\s*closed$/i.test(title)) continue;
      const day = field('edgtf-el-item-day');
      const month = field('edgtf-el-item-month');
      const weekday = field('edgtf-el-item-weekday');
      const date = concertDate(weekday, day, month, today);
      if (date && (date < scope.from || (scope.to && date > scope.to))) continue;
      const links = find(card, (n) => tag(n, 'a') && (cls(n, 'edgtf-el-item-link-outer') || cls(n, 'edgtf-el-item-link')));
      const hrefs = [...new Set(links.map((n) => attr(n, 'href')?.trim()).filter(Boolean))];
      const href = hrefs[0];
      const slug = hrefs.length === 1 ? /^(?:https:\/\/kunstfabrik-schlot\.de)?\/event\/((?:[a-z0-9-]|%[a-fA-F0-9]{2})+)\/?$/.exec(href ?? '')?.[1] : null;
      // Validate UTF-8 letters, marks and the observed middle dot without changing the permalink.
      const safeSlug = slug && [...slug.matchAll(/(?:%[a-fA-F0-9]{2})+/g)].every(([escape]) => {
        try {
          const decoded = decodeURIComponent(escape);
          return !/[\x00-\x7f]/.test(decoded) && /^[\p{L}\p{M}·]+$/u.test(decoded);
        } catch {
          return false;
        }
      });
      const url = safeSlug ? `https://kunstfabrik-schlot.de/event/${slug}/` : null;
      rows.push({
        locator: url ? `/event/${slug}/` : `programme-card-${index + 1}`,
        title,
        show: { date, time: null },
        rawDateText: [weekday, day, month].filter(Boolean).join(' ') || null,
        eventUrl: url ?? (hrefs.length ? 'about:invalid' : null),
        occurrenceUrl: url,
        noticeText: /^(?:abgesagt|cancelled|canceled|verschoben|postponed|verlegt|relocated|ausverkauft|sold out)\b/i.test(title) ? title : null,
      });
    } else {
      const label = field('event-ticket-name');
      const [ , title, day, month, year] = /^(Combo Workshop) (\d{2})\.(\d{2})\.(\d{4})$/.exec(label) ?? [];
      const address = field('event-ticket-location');
      if (!title || !day || !month || !year || !/Invalidenstraße 117, 10115, Berlin.*\(Jazzclub Schlot\)$/i.test(address))
        throw Error('schlot-workshop-inventory');
      const date = helpers.dateFromParts(day, month, year);
      const parsed = new Date(date);
      if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date || workshopDates.has(date))
        throw Error('schlot-workshop-inventory');
      workshopDates.add(date);
      if (date < scope.from || (scope.to && date > scope.to)) continue;
      rows.push({
        locator: `workshop-${date}`,
        title,
        show: { date, time: null },
        rawDateText: `${day}.${month}.${year}`,
        room: source.servedLocationIds[0] ?? null,
        eventUrl: workshopPage,
      });
    }
  }
  // A bounded window is empty only after both required inventories prove it.
  const emptyEvidence = !isProgramme && input.state === true && rows.length === 0;
  return {
    state: isProgramme ? rows.length === 0 : null,
    page: {
      rows,
      links: [],
      termination: emptyEvidence ? 'explicit-empty' : 'source-end',
      emptyEvidence,
      hydrationMatched: true,
      scopeProven: true,
      locationIds: [...source.servedLocationIds],
      evidenceLocator: listClass,
    },
  };
}
