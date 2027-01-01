const home = 'https://www.tempodrom.de/';
const programme = 'https://www.tempodrom.de/programm-und-tickets/';
const detailReason = 'performance-fields';
const building = 'location:tempodrom-building';
const large = 'location:tempodrom-grosse-arena';
const small = 'location:tempodrom-kleine-arena';
const weekdays = ['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'];
const badgeLabels = { moved: 'Verschoben', sold: 'Ausverkauft', canceled: 'Abgesagt', vvk: 'Bald im VVK' };
const statusControls = { Ausverkauft: 'sold', 'Termin verschoben': 'moved', 'Die Veranstaltung wurde abgesagt': 'canceled', 'Bald im VVK Email-Erinnerung erhalten': 'vvk', 'Tickets kaufen': 'tickets', 'Premium Lounge Upgrade': 'tickets' };

/** @typedef {TransitionHtmlNode} Node */
/** @typedef {ReturnType<typeof readers>} Readers */
/** @typedef {{url: string, name: string, description: string, startDate?: string | null, endDate?: string | null, doorTime?: string, eventStatus: string, location: {name?:unknown,address?:{streetAddress?:unknown,postalCode?:unknown,addressLocality?:unknown,addressCountry?:unknown}}, offers?: Record<string, unknown>}} EventData */
/** @typedef {{name:string, signature:string, start:string, end:string, flags:string[], badges:string[], listedStart:string|null, listedEnd:string|null, required:boolean}} Card */
/** @typedef {{from:string,to:string,title:string,old:boolean}} Change */
/** @typedef {{url:string,date:string,change:Change}} Related */
/** @typedef {{cards:Record<string,Card>,history:Record<string,{parent:string,reference:Related}>,changes:Record<string,Change>,pending:number}} State */

/** @param {string} code @returns {never} */
function fail(code) { throw new Error(code); }

/** @param {TransitionHelpers} helpers */
function readers(helpers) {
  const { attr, tag, cls } = helpers;
  return helpers.createHtmlReaders({
    hidden: n => ['script','style','template','noscript'].some(name => tag(n,name)) || attr(n,'hidden') !== undefined || attr(n,'aria-hidden')?.toLowerCase() === 'true' || cls(n,'w-condition-invisible') || cls(n,'d-none') || /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\s*(?:!important)?\s*(?:;|$)/i.test(attr(n,'style') ?? ''),
    isBlock: n => /^(p|div|section|article|li|ul|ol|tr|td|th|h[1-6])$/.test(n.name ?? ''),
    fail,
  });
}

/** @param {string} input @param {string} [_base] */
function detailUrl(input, _base) {
  const path = input.startsWith(home) ? input.slice(home.length - 1) : input.startsWith('event/') ? '/' + input : input;
  if (!/^\/event\/[a-z0-9_%.-]+\/$/i.test(path) || /^\/event\/\.{1,2}\/$/.test(path)) fail('unexpected-detail-url');
  return home.slice(0, -1) + path;
}

/** @param {string} input @param {string} base */
function primaryLink(input, base) {
  return /^(?:(?:https:\/\/www\.tempodrom\.de)?\/)?event\/[^/?#]+\/(?:[?#].*)?$/.test(input) ? detailUrl(input, base) : null;
}

/** @param {string} input */
function safeTicket(input) {
  const url = /^www\.[a-z0-9.-]+\.[a-z]{2,}\//i.test(input) ? 'https://' + input : input;
  const match = /^https?:\/\/[a-z0-9.-]+(?::\d+)?(?=\/|\?|#|$)(?:[^?#]*)?(?:\?([^#]*))?/i.exec(url);
  if (!match || (match[1] ?? '').split('&').some(p => /token|secret|password|signature|api.?key|authorization/i.test(decodeURIComponent(p.split('=')[0] ?? '')))) fail('unsafe-ticket-url');
  return url; // The trusted row policy canonicalizes external links.
}

/** @param {string} date */
function checkDate(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0,10) !== date) fail('invalid-civil-date');
  return date;
}

/** @param {string} value */
function civil(value) {
  const m = /^(\d{4}-\d{2}-\d{2})(?:T(([01]\d|2[0-3]):[0-5]\d):00)?$/.exec(value);
  if (!m?.[1]) return fail('unsupported-civil-schedule');
  return { date: checkDate(m[1]), time: m[2] ?? null };
}

/** @param {string} text @param {TransitionHelpers} helpers */
function germanDate(text, helpers) {
  const m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(text);
  if (!m?.[1] || !m[2] || !m[3]) return fail('invalid-notice-date');
  return checkDate(helpers.dateFromParts(m[1], m[2], m[3]));
}

/** @param {string} text @param {TransitionHelpers} h */
function germanHeading(text, h) {
  const part = `(\\d{1,2})\\. (${h.germanShortMonths.join('|')})\\.? (\\d{4})`;
  const range = new RegExp('^' + part + ' bis ' + part + '$').exec(text);
  /** @param {string | undefined} d @param {string | undefined} m @param {string|undefined} y */
  const date = (d, m, y) => checkDate(h.dateFromParts(d ?? '', String(h.germanMonthNumber(m ?? '', true)), y ?? ''));
  if (range) return { from: date(range[1], range[2], range[3]), to: date(range[4], range[5], range[6]) };
  const single = new RegExp(`^(${weekdays.join('|')}), ${part}$`).exec(text);
  if (!single) return fail('invalid-visible-date-heading');
  const from = date(single[2], single[3], single[4]);
  if (weekdays[new Date(from).getUTCDay()] !== single[1]) fail('visible-weekday-mismatch');
  return { from, to: from };
}

/** @param {Node} doc @param {TransitionHelpers} h @returns {EventData[]} */
function structured(doc, h) {
  const [script, ...rest] = h.findNodes(doc, n => h.tag(n, 'script') && h.attr(n, 'type') === 'application/ld+json');
  if (!script || rest.length) return fail('ambiguous-structured-programme');
  const data = JSON.parse(h.rawNodeText(script));
  const rows = Array.isArray(data) ? data : [data];
  if (!rows.length) fail('unproven-empty-programme');
  return rows.map(e => {
    if (!e || typeof e !== 'object' || Array.isArray(e) || e['@type'] !== 'Event' || ['name','description','url','eventStatus'].some(k => typeof e[k] !== 'string') || ['startDate','endDate'].some(k => e[k] != null && typeof e[k] !== 'string') || !e.location || typeof e.location !== 'object' || e.doorTime !== undefined && typeof e.doorTime !== 'string' || e.offers !== undefined && (!e.offers || typeof e.offers !== 'object' || Array.isArray(e.offers))) fail('invalid-event-fields');
    if (detailUrl(e.url) !== e.url) fail('noncanonical-event-url');
    if (e.startDate) civil(e.startDate);
    if (e.endDate) civil(e.endDate);
    if (e.doorTime) civil(e.doorTime);
    return e;
  });
}

/** @param {EventData} e @param {string} label */
function unknownClock(e, label) {
  return Boolean(e.startDate && e.endDate && civil(e.startDate).time === '00:00' && civil(e.startDate).date === civil(e.endDate).date && e.doorTime === undefined && label === 'Beginn: tbd | Einlass: tbd');
}

/** @param {EventData} e @param {TransitionHelpers} h */
function signature(e, h) {
  return h.sha256(JSON.stringify([e.name,e.description,e.doorTime ?? null,e.eventStatus,e.location,e.offers ?? null]));
}

/** @param {TransitionScope} scope @param {string|null} from @param {string|null} to */
function overlaps(scope, from, to) {
  return scope.kind === 'all-published' || (!(scope.from && to && to < scope.from) && !(scope.to && from && from > scope.to));
}

/** @param {Node} doc @param {Readers} r @param {TransitionHelpers} h @param {TransitionScope} scope @returns {State} */
function readProgramme(doc, r, h, scope) {
  const { find, one, clean } = r;
  const { attr, cls, tag } = h;
  one(doc, n => tag(n,'h1') && clean(n) === 'Programm & Tickets', 'missing-programme-heading');
  if (attr(one(doc, n => tag(n,'link') && attr(n,'rel') === 'canonical', 'missing-programme-canonical'),'href') !== programme) fail('programme-canonical-mismatch');
  const list = one(doc, n => cls(n,'event-list-program'), 'missing-programme-list');
  if (find(doc, n => (attr(n,'rel') ?? '').split(/\s+/).includes('next') || /pagination|load.?more|infinite|next-page/i.test(attr(n,'class') ?? '')).length || find(list, n => tag(n,'form') || tag(n,'select')).length) fail('unsupported-programme-continuation');
  const data = structured(doc, h);
  const entries = find(list, n => cls(n,'event-item'));
  const byUrl = new Map(data.map(e => [e.url,e]));
  if (!entries.length || entries.length !== data.length || byUrl.size !== data.length) fail('programme-card-data-mismatch');
  /** @type {State} */
  const state = { cards: {}, history: {}, changes: {}, pending: 0 };
  for (const entry of entries) {
    const href = detailUrl(attr(entry,'data-href') ?? '', programme);
    const e = byUrl.get(href);
    if (!e || state.cards[href]) return fail('duplicate-or-unstructured-card');
    const link = one(entry, n => tag(n,'a') && cls(n,'stretched-link'), 'missing-primary-card-link');
    if (detailUrl(attr(link,'href') ?? '', programme) !== href) fail('conflicting-primary-card-link');
    const name = h.cleanText(h.decodeEntities(e.name));
    if (clean(one(entry, n => tag(n,'h3'), 'missing-card-title')) !== name) fail('card-title-mismatch');
    /** @param {string} suffix */
    const listingDate = (suffix) => {
      const day = attr(entry,'data-day'+suffix);
      if (!day) return null;
      if (!/^\d{8}$/.test(day) || attr(entry,'data-month'+suffix) !== day.slice(0,6)) return fail('card-date-mismatch');
      return checkDate(`${day.slice(0,4)}-${day.slice(4,6)}-${day.slice(6)}`);
    };
    const start = e.startDate ? civil(e.startDate) : null;
    const end = e.endDate ? civil(e.endDate) : null;
    const listedStart = listingDate('');
    const rawEnd = listingDate('-end');
    const listedEnd = rawEnd === '1970-01-01' ? null : rawEnd;
    if (start && listedStart && listedStart !== start.date || end && listedEnd && listedEnd !== end.date) fail('card-date-mismatch');
    const times = find(entry, n => cls(n, 'event-info-times'));
    const label = times.length === 1 && times[0] ? clean(times[0]) : '';
    if (!unknownClock(e,label)) {
      if (start?.time) {
        const doors = e.doorTime ? civil(e.doorTime) : null;
        const show = `Beginn: ${start.time} Uhr`;
        if (doors ? label !== `${show} | Einlass: ${doors.time} Uhr` : start.time === '00:00' || label !== show && !label.startsWith(show+' | Einlass: ')) fail('card-labelled-times-mismatch');
      } else if (start && times.length) fail('untyped-range-card-clock');
    }
    /** @type {string[]} */
    const badges = [];
    const flags = find(entry, n => cls(n,'no-tickets')).flatMap(n => {
      const text = clean(n);
      const classes = Object.keys(badgeLabels).filter(k => cls(n,k));
      const expected = Object.entries(badgeLabels).find(([,label]) => label === text)?.[0];
      if (!text || classes.length > 1 || expected && expected !== classes[0]) fail('unsupported-card-status');
      if (!expected) badges.push(text);
      const key = classes[0];
      return key ? [key === 'vvk' ? 'presale' : key] : [];
    });
    if (flags.length !== new Set(flags).size || badges.length !== new Set(badges).size) fail('unsupported-card-status');
    const required = overlaps(scope, start?.date ?? listedStart, end?.date ?? listedEnd);
    state.cards[href] = { name, signature:signature(e,h), start:e.startDate ?? '', end:e.endDate ?? '', flags, badges, listedStart, listedEnd, required };
    if (required) state.pending++;
  }
  const primaryLinks = new Set(find(doc, n => tag(n,'a')).map(n => primaryLink(attr(n,'href') ?? '', programme)).filter(url => url !== null));
  if (primaryLinks.size !== entries.length || [...primaryLinks].some(url => !state.cards[url])) fail('unparsed-primary-event-link');
  return state;
}

/** @param {string} url @returns {TransitionPage['links'][number]} */
function detailLink(url) { return { url, kind:'detail', representation:'html', reason:detailReason }; }

/** @param {Node} node @param {TransitionHelpers} h @returns {string} */
function headingText(node,h) {
  if (h.cls(node,'atc-tempodrom')) return '';
  return node.children ? node.children.map(child => headingText(child,h)).join('') : node.data ?? '';
}

/** @param {string} date @param {string|null} time @param {string} rawTimeText @returns {RowClock} */
function clock(date,time,rawTimeText) { return {date,time,rawTimeText}; }

/** @param {RowClock} show @param {string} rule */
function priorHour(show,rule) {
  const time = show.time;
  if (!time) return fail('corroborated-slot-clock-required');
  const minutes = Number(time.slice(0,2))*60 + Number(time.slice(3)) - 60;
  const date = new Date(Date.parse(show.date) + Math.floor(minutes/1440)*86400000).toISOString().slice(0,10);
  const total = (minutes+1440)%1440;
  return clock(date,`${String(Math.floor(total/60)).padStart(2,'0')}:${String(total%60).padStart(2,'0')}`,rule);
}

/** @param {Node} doc @param {EventData} e @param {Card} card @param {string} listingUrl @param {TransitionHtmlNode} body @param {Readers} r @param {TransitionHelpers} h */
function detailStatus(doc,e,card,listingUrl,body,r,h) {
  /** @type {RowNotice[]} */
  const notices = card.badges.map(text => ({kind:'other',text,evidenceUrls:[listingUrl],...(listingUrl === programme ? {programmeBadgeLocator:`.event-item[data-href="${e.url}"] .no-tickets`} : {})}));
  /** @param {string} text */
  const unknown = text => notices.push({kind:'other',text});
  const control = r.find(doc,n => h.tag(n,'a') && h.cls(n,'big-btn')).flatMap(n => {
    const states = (h.attr(n,'class') ?? '').split(/\s+/).filter(key => Object.hasOwn(badgeLabels,key));
    const text = r.clean(n);
    const recognized = Object.entries(statusControls).find(([label]) => label === text)?.[1];
    if (!text || states.length > 1 || recognized && (states[0] ?? 'tickets') !== recognized) fail('changed-status-control');
    if (!recognized) unknown(text);
    const key = states[0] ?? recognized;
    return key ? [key === 'vvk' ? 'presale' : key] : [];
  });
  if (JSON.stringify([...card.flags].sort()) !== JSON.stringify(control.filter(v => ['moved','sold','canceled','presale'].includes(v)).sort())) fail('card-detail-status-mismatch');
  if (!e.eventStatus.trim()) fail('unsupported-machine-status');
  const status = e.eventStatus.replace(/^https?:\/\/schema\.org\//,'');
  if (!['EventScheduled','EventCancelled'].includes(status)) unknown(e.eventStatus);
  return {notices,control,status,description:r.clean(body),unknownStatus:notices.length > 0};
}

/** @param {Node} doc @param {EventData} e @param {Card} card @param {Readers} r @param {TransitionHelpers} h */
function detailFields(doc,e,card,r,h) {
  const {find,one,clean} = r;
  const {attr,tag,cls} = h;
  const canonical = detailUrl(attr(one(doc,n => tag(n,'link') && attr(n,'rel')==='canonical','missing-detail-canonical'),'href') ?? '', e.url);
  if (canonical !== e.url || signature(e,h) !== card.signature || (e.startDate && card.start && e.startDate !== card.start) || (e.endDate && card.end && e.endDate !== card.end)) fail('programme-detail-field-mismatch');
  const data = {...e,startDate:e.startDate || card.start,endDate:e.endDate || card.end};
  const side = one(doc,n => cls(n,'side-teaser-menu'),'missing-event-header');
  const title = h.cleanText(h.decodeEntities(data.name));
  const selectedTitle = clean(one(side,n => tag(n,'h1'),'missing-detail-title'));
  const sub = one(side,n => tag(n,'h2'),'missing-detail-subtitle');
  const subtitle = clean(sub);
  const support = find(sub,n => cls(n,'event-info-support'));
  let comparableSubtitle = subtitle;
  if (support.length) {
    if (support.length !== 1 || !support[0] || !/^Support: /.test(clean(support[0]))) return fail('unsupported-support-subtitle');
    comparableSubtitle = subtitle.replace(clean(support[0]),'- ' + clean(support[0]).slice('Support: '.length));
  }
  if (comparableSubtitle !== h.cleanText(h.decodeEntities(data.description))) fail('detail-subtitle-mismatch');
  const dl = one(side,n => tag(n,'dl'),'missing-labelled-header');
  const fields = new Map();
  let key = '';
  for (const n of dl.children ?? []) {
    if (tag(n,'dt')) key = clean(n);
    else if (tag(n,'dd')) {
      if (!['Einlass','Beginn','Ort','Preis'].includes(key) || fields.has(key)) fail('unexpected-header-field');
      fields.set(key,clean(n));
    }
  }
  const room = /** @type {string|undefined} */ (fields.get('Ort'));
  const place = data.location;
  if (place.name !== 'Tempodrom Berlin' || place.address?.streetAddress !== 'Möckernstr. 10' || place.address.postalCode !== '10963' || place.address.addressLocality !== 'Berlin' || place.address.addressCountry !== 'DE') fail('conflicting-structured-location');
  const location = room === 'Große Arena' ? large : room === 'Kleine Arena' ? small : building;
  const heading = one(side,n => cls(n,'date') && cls(n,'txt'),'missing-visible-date');
  const rawDate = h.cleanText(headingText(heading,h));
  const visible = rawDate ? germanHeading(rawDate,h) : null;
  const machineStart = data.startDate ? civil(data.startDate) : null;
  const machineEnd = data.endDate ? civil(data.endDate) : null;
  const dates = [machineStart?.date,card.listedStart,visible?.from].filter(Boolean);
  const ends = [machineEnd?.date,card.listedEnd,visible?.to].filter(Boolean);
  if (new Set(dates).size > 1 || new Set(ends).size > 1) fail('visible-structured-date-mismatch');
  return {data,title,usableTitle: Boolean(title) && selectedTitle === title,subtitle,fields,room,location,rawHeader:clean(side),date:dates[0] ?? null,endDate:ends[0] ?? null,machineStart,machineEnd};
}

/** @param {Node} body @param {string} url @param {Change|undefined} change @param {Readers} r @param {TransitionHelpers} h @returns {Related[]} */
function relatedLinks(body,url,change,r,h) {
  return r.find(body,n => h.tag(n,'a') && Boolean(h.attr(n,'href'))).flatMap(a => {
    const href = primaryLink(h.attr(a,'href') ?? '',url);
    if (!href || href === url) return [];
    const literal = r.clean(a);
    if (!change || !/^\d{1,2}\.\d{1,2}\.\d{4}$/.test(literal)) return fail('unqualified-linked-history');
    const date = germanDate(literal,h);
    if (date !== (change.old ? change.to : change.from)) fail('linked-history-date-mismatch');
    return [{url:href,date,change}];
  });
}

/** @param {{title:string,subtitle:string,description:string,date:string,body:Node,url:string}} event @param {Readers} r @param {TransitionHelpers} h */
function movedNotice({title,subtitle,description,date,body,url},r,h) {
  const elvis = /^Die Veranstaltung [„"](.+?)[“"] vom (\d{1,2}\.\d{1,2}\.\d{4}) wird auf den (\d{1,2}\.\d{1,2}\.\d{4}) verschoben\./.exec(description);
  const lune = /^Statement des Veranstalters:\s*(Das Konzert wurde vom (\d{1,2}\.\d{1,2}\.\d{4}) auf den (\d{1,2}\.\d{1,2}\.\d{4}) verschoben\.)/.exec(description);
  const jenke = /^Statement des Veranstalters:\s*["„]Leider muss die Tour von (.+?), am (\d{1,2}\.\d{1,2}\.\d{4}), aus terminlichen Gründen verschoben werden\. Die Tickets behalten ihre Gültigkeit für den neuen Termin am (\d{1,2}\.\d{1,2}\.\d{4})\s*\./.exec(description);
  const chained = subtitle === 'VERSCHOBEN!' ? /^Achtung: Die Show, welche ursprünglich am \d{1,2}\.\d{1,2}\.\d{4} in der Zitadelle stattfinden sollte und dann am \d{1,2}\.\d{1,2}\.\d{4} im Tempodrom, muss erneut verschoben werden\. Neuer Termin ist der (\d{1,2}\.\d{1,2}\.\d{4})\./.exec(description) : null;
  const target = chained ?? /^verschoben auf den (\d{1,2}\.\d{1,2}\.\d{4})(?:\s*\||$)/i.exec(subtitle);
  if (!target?.[1]) return fail('unsupported-reschedule-notice');
  const to = germanDate(target[1],h);
  const match = elvis ?? lune ?? jenke;
  const rows = [...description.matchAll(/Vom (\d{1,2}\.\d{1,2}\.\d{4}) verlegt auf den (\d{1,2}\.\d{1,2}\.\d{4})/g)];
  const multi = !match && subtitle === target[0] && rows.length >= 2 && rows.length <= 4 && new Set(rows.map(row => row[1])).size === rows.length && rows.every(row => germanDate(row[2] ?? '',h) > germanDate(row[1] ?? '',h)) ? rows.filter(row => germanDate(row[1] ?? '',h) === date) : [];
  const one = multi.length === 1 ? multi[0] : null;
  const moved = one?.[2] && germanDate(one[2],h) === to && r.find(body,a => h.tag(a,'a') && r.clean(a) === one[2] && Boolean(primaryLink(h.attr(a,'href') ?? '',url))).length === 1 ? one : null;
  const placeholder = !match && !moved && description === 'Weitere Infos folgen.' && subtitle === target[0];
  if (!match && !placeholder && !moved && !chained || match && (germanDate(match[2] ?? '',h) !== date || germanDate(match[3] ?? '',h) !== to || Boolean(elvis || jenke) && h.cleanText(h.decodeEntities(match[1] ?? '')) !== title) || (placeholder || chained) && to <= date) fail('unsupported-reschedule-notice');
  return {to, text:chained?.[0] ?? match?.[0] ?? moved?.[0] ?? subtitle};
}

/** @param {Node} body @param {string} title @param {{date:string,time:string|null}} start @param {string} end @param {string} description @param {string} rawHeader @param {string[]} paragraphs @param {Readers} r @param {TransitionHelpers} h @param {State['cards']} cards @param {TransitionScope} scope @param {string} today */
function performanceSlots(body,title,start,end,description,rawHeader,paragraphs,r,h,cards,scope,today) {
  const tables = r.find(body,n => h.tag(n,'table'));
  if (start.time === null && /^(?:Roncalli Weihnachtscircus|Holiday on Ice)(?:\s|$)/.test(title) && !tables.length) fail('missing-required-performance-table');
  /** @type {RowClock[]} */
  const slots = [];
  let relativeDoors = null;
  if (tables[0] && tables[1] && tables.length === 2 && start.time === null && /^Roncalli Weihnachtscircus\b/.test(title)) {
    const [outer, table] = tables;
    const innerRows = r.find(table,n => h.tag(n,'tr'));
    const wrapperRows = r.find(outer,n => h.tag(n,'tr')).filter(row => !innerRows.includes(row));
    const wrapperCells = wrapperRows.flatMap(row => (row.children ?? []).filter(n => h.tag(n,'td') || h.tag(n,'th')));
    const wrapper = wrapperCells.find(cell => h.tag(cell,'td') && cell.children?.includes(table));
    const extras = wrapper?.children?.filter(n => n !== table) ?? [];
    if (!wrapper || wrapperRows.some(row => (row.children ?? []).filter(n => n.name).length !== 1) ||
        wrapperCells.length !== wrapperRows.length || wrapperCells.some(n => n !== wrapper && r.clean(n)) ||
        extras.some(n => !h.tag(n,'p') && r.clean(n)) || r.clean(outer) !== wrapperRows.map(r.clean).filter(Boolean).join(' ')) fail('unsupported-performance-table');
    // The only prose in this layout is the orchestra marker's explanatory note.
    const notes = extras.map(r.clean).filter(Boolean);
    const [note] = notes;
    if (notes.length > 1 || (note && ((note.match(/\*/g) ?? []).length !== 1 ||
        !/(?:shows|vorstellungen).*mit.{0,55}symphonie[- ]orchester/i.test(note) ||
        /\d|\b(?:uhr|beginn|einlass|abgesagt|absage|entfällt|entfallen|verlegt|verschoben|ausverkauft|cancelled|canceled|postponed)\b|fällt.{0,80} aus|findet.{0,80} nicht statt/i.test(note)))) fail('unexpected-performance-table-prose');
    const [heading,...dataRows] = innerRows;
    const cells = (/** @type {Node} */ row) => r.find(row,n => h.tag(n,'td') || h.tag(n,'th')).map(r.clean);
    if (!heading || JSON.stringify(cells(heading)) !== '["Datum","Beginn"]') fail('unsupported-table-row');
    const parts = new Set();
    let marked = false;
    for (const row of dataRows) {
      const values = cells(row);
      const [rawDate,rawTimes] = values;
      if (values.length !== 2 || !/^\d{2}\.\d{2}\.\d{4}$/.test(rawDate ?? '') || !/^(?:[01]?\d|2[0-3]):[0-5]\d\*?(?:, (?:[01]?\d|2[0-3]):[0-5]\d\*?)* Uhr$/.test(rawTimes ?? '')) fail('unsupported-table-time-cell');
      const date = germanDate(rawDate ?? '',h);
      if (date < start.date || date > end) fail('table-date-outside-range');
      for (const [,time,star] of (rawTimes ?? '').matchAll(/(\d{1,2}:\d{2})(\*)?/g)) {
        const show = (time ?? '').padStart(5,'0');
        const key = `${date}T${show}:00`;
        if (parts.has(key)) fail('duplicate-or-empty-performance-slots');
        parts.add(key);
        const owners = Object.values(cards).filter(c => c.start === key && /\bRoncalli\b.*Symphonie[- ]Orchester/i.test(c.name));
        if (!star) {
          if (owners.length) fail('unproven-starred-performance-owner');
          slots.push(clock(date,show,r.clean(row)));
        }
        else {
          marked = true;
          // The table can retain past performances after their cards leave the upcoming programme.
          if (!owners.length && scope.kind === 'date-bounded' && scope.from && date < scope.from && date < today) continue;
          // The marked starts belong to distinct, independently required programme cards.
          if (owners.length !== 1 || (owners[0]?.end && owners[0].end !== date) || (overlaps(scope,date,date) && !owners[0]?.required)) fail('unproven-starred-performance-owner');
        }
      }
    }
    if (marked !== Boolean(note)) fail('unproven-starred-performance-owner');
  } else if (tables.length === 1 && tables[0] && start.time === null &&
      /^Roncalli Weihnachtscircus\b/.test(title) && paragraphs.includes('Spielplan') &&
      r.find(tables[0],n => h.tag(n,'tr'))[0]?.children?.filter(n => n.name).length === 2) {
    const [table] = tables;
    const [intro, heading, scheduled, note, ...extra] = (body.children ?? []).filter(n => r.clean(n));
    const doorsRule = 'Einlass: Der Einlass findet jeweils 1 Stunde vorher statt.';
    // Only the dated table carries starts. The adjacent note supplies a uniform doors offset and duration prose.
    const prose = note ? r.clean(note) : '';
    const duration = prose.startsWith(doorsRule + ' Dauer: ') ? prose.slice(doorsRule.length + 8) : '';
    const unmodeled = /\d{1,2}[.:]\d{1,2}|\*|\b(?:uhr|beginn\w*|einlass|spielzeit\w*|spielplan|abgesagt|absage\w*|entfällt|entfallen|verlegt|verschoben|ausverkauft|cancel\w*|postpone\w*)\b|fällt.{0,80} aus|findet.{0,80} nicht statt/i;
    if (!intro || !h.tag(intro,'p') || unmodeled.test(r.clean(intro)) || !heading || !h.tag(heading,'p') ||
        r.clean(heading) !== 'Spielplan' || scheduled !== table || !note || !h.tag(note,'p') || extra.length ||
        !duration || !/\b\d+(?: \d+\/\d+)? Stunden?\b/.test(duration) || unmodeled.test(duration) ||
        r.clean(body) !== [intro,heading,table,note].map(r.clean).join(' ')) fail('unexpected-performance-table-prose');
    const sections = (table.children ?? []).filter(n => n.name);
    const [tbody] = sections;
    const dataRows = tbody?.children?.filter(n => n.name) ?? [];
    if (sections.length !== 1 || !tbody || !h.tag(tbody,'tbody') || !dataRows.length ||
        r.clean(table) !== dataRows.map(r.clean).join(' ')) fail('unsupported-performance-table');
    const dates = new Set();
    for (const row of dataRows) {
      const cells = (row.children ?? []).filter(n => n.name);
      const [day,times] = cells.map(r.clean);
      if (!h.tag(row,'tr') || cells.length !== 2 || cells.some(n => !h.tag(n,'td') || n.children?.some(c => c.type !== 'text') ||
          h.attr(n,'colspan') !== undefined || h.attr(n,'rowspan') !== undefined) ||
          r.clean(row) !== `${day} ${times}` || !/^\d{2}\.\d{2}\.\d{4}$/.test(day ?? '') ||
          !/^(?:[01]?\d|2[0-3]):[0-5]\d(?:, (?:[01]?\d|2[0-3]):[0-5]\d)* Uhr$/.test(times ?? '')) fail('unsupported-table-time-cell');
      const date = germanDate(day ?? '',h);
      if (date < start.date || date > end) fail('table-date-outside-range');
      if (dates.has(date)) fail('duplicate-or-empty-performance-slots');
      dates.add(date);
      for (const [time] of (times ?? '').matchAll(/\d{1,2}:\d{2}/g)) {
        const show = time.padStart(5,'0');
        if (Object.values(cards).some(c => c.start === `${date}T${show}:00` && /\bRoncalli\b.*Symphonie[- ]Orchester/i.test(c.name)))
          fail('unproven-starred-performance-owner');
        slots.push(clock(date,show,r.clean(row)));
      }
    }
    relativeDoors = doorsRule;
  } else if (tables[0]) {
    if (start.time !== null || tables.length !== 1 || !(/Spielzeiten \(Beginn\)/.test(description) || /Spielplan \d{4} mit Beginnzeiten/.test(description))) fail('unsupported-performance-table');
    for (const row of r.find(tables[0],n => h.tag(n,'tr'))) {
      const raw = r.clean(row);
      const cells = r.find(row,n => h.tag(n,'td') || h.tag(n,'th')).map(r.clean);
      const dates = [...raw.matchAll(/\b\d{2}\.\d{2}\.\d{4}\b/g)];
      const times = [...raw.matchAll(/\b\d{1,2}:\d{2}\b/g)];
      if (cells.length !== 3) fail('unsupported-table-cells');
      if (!dates.length) {
        if (times.length || raw !== 'Tag Datum Spielzeiten (Beginn)') fail('unsupported-table-row');
        continue;
      }
      if (!/^\d{2}\.\d{2}\.\d{4}$/.test(cells[1] ?? '') || !/^\d{1,2}:\d{2}(?: Uhr)?(?: \+ \d{1,2}:\d{2}(?: Uhr)?)*$/.test(cells[2] ?? '') || dates.length !== 1 || !times.length) fail('unsupported-table-time-cell');
      const date = germanDate(dates[0]?.[0] ?? '',h);
      if (date < start.date || date > end) fail('table-date-outside-range');
      for (const [time] of times) slots.push(clock(date,time.padStart(5,'0'),raw));
    }
    relativeDoors = paragraphs.find(p => /^Einlass findet jeweils 1 Stunde vorher statt\./.test(p) || /^Der Einlass ist jeweils 1 Stunde vorher\.$/.test(p));
  } else if (start.time === null && /^MARILLION$/i.test(title)) {
    if (!paragraphs.includes('2 Tage hintereinander. 2 verschiedene Programme. Eine große Fan-Party !') || Date.parse(end)-Date.parse(start.date) !== 86400000) fail('unproven-two-programme-dates');
    for (const date of [start.date,end]) slots.push(clock(date,null,rawHeader+' / '+paragraphs[1]));
  } else {
    if (start.time === null && (/\b\d{1,2}:\d{2}(?:\s*Uhr)?\b/.test(description) || /\b(?:Spielplan|Spielzeiten|Beginnzeiten|Session|Vorstellungen)\s*:/i.test(description))) fail('new-range-performance-schedule');
    slots.push(clock(start.date,start.time,rawHeader));
  }
  if (!slots.length || new Set(slots.map(s=>s.date+'T'+s.time)).size !== slots.length) fail('duplicate-or-empty-performance-slots');
  return {slots,expanded:tables.length > 0 || slots.length > 1,relativeDoors};
}

/** @param {Node} doc @param {EventData} e @param {Card} card @param {string} listingUrl @param {Readers} r @param {TransitionHelpers} h @param {TransitionInput['context']} context @param {string|undefined} fetchedAt @param {State['cards']} cards */
function readDetail(doc,e,card,listingUrl,r,h,context,fetchedAt,cards) {
  const { data,title,usableTitle,subtitle,fields,room,location,rawHeader,date,endDate,machineStart,machineEnd } = detailFields(doc,e,card,r,h);
  const body = r.one(doc,n => h.attr(n,'id') === 'event-txt-1','missing-description');
  const {notices,control,status,description,unknownStatus} = detailStatus(doc,data,card,listingUrl,body,r,h);
  /** @type {RowFact[]} */
  const rows = [];
  /** @type {Change|undefined} */
  let change;
  /** @type {RowFact['kind']} */
  let kind = 'performance';
  /** @type {RowFact['lifecycle']} */
  let lifecycle = status === 'EventScheduled' ? 'scheduled' : 'unknown';
  /** @param {RowNotice['kind']} kind @param {string} text @param {RowSchedule|null} [prior] */
  const notice = (kind,text,prior = null) => notices.push({kind,text,priorSchedule:prior,priorLocationIds:prior ? [location] : [],evidenceUrls:[listingUrl,e.url]});
  if (!date) {
    const cancelled = control.includes('canceled');
    if (endDate || control.includes('moved') || r.find(body,n => h.tag(n,'table')).length || /^(?:Roncalli Weihnachtscircus|Holiday on Ice|MARILLION)(?:\s|$)/i.test(title) || /^(?:Ersatztermin|Verschoben|Verlegt|Postponed|Cancelled)/i.test(subtitle) || /\b(?:Spielplan|Spielzeiten|Beginnzeiten|Session|Vorstellungen)\s*:|\b(?:verlegt|verschoben|abgesagt)\b/i.test(description) || (status === 'EventCancelled') !== cancelled || cancelled !== /ABGESAGT/i.test(subtitle)) fail('undated-production-shape-unproven');
    rows.push({title:usableTitle ? title : '',kind:'performance',locator:'#event-txt-1',eventUrl:e.url});
    return {rows,related:[],change};
  }
  const start = {date,time:machineStart?.time ?? null};
  const end = endDate ?? date;
  if (!usableTitle && date !== end) fail('untitled-production-slot-count-unproven');
  const begins = fields.get('Beginn');
  const doors = fields.get('Einlass');
  const tbd = unknownClock(data,`Beginn: ${begins} | Einlass: ${doors}`);
  if (tbd) start.time = null;
  const unusableShowTime = start.time === null && !tbd && (data.doorTime !== undefined || fields.has('Beginn') || fields.has('Einlass'));
  if (machineEnd?.time || end < date) fail('unsupported-end-date');
  /** @type {RowSchedule} */
  const base = { show:clock(date,start.time,begins ? 'Beginn ' + begins : rawHeader), doors:null, end:start.time === null && !tbd && (machineStart || end !== date) ? clock(end,null,rawHeader) : null, rawDateText:rawHeader };
  if (start.time !== null) {
    if (end !== date || begins !== start.time+' Uhr') fail('labelled-show-mismatch');
    const door = data.doorTime ? civil(data.doorTime) : null;
    if (door && door.date === date && door.time !== null && doors === door.time+' Uhr') base.doors = clock(door.date,door.time,'Einlass '+doors);
  } else if (unusableShowTime) {
    if (machineStart || date !== end) fail('ambiguous-range-clock');
    base.end = null;
  }
  if (control.includes('moved')) {
    if (status !== 'EventCancelled' || control.some(v => v === 'sold' || v === 'canceled')) fail('contradictory-reschedule');
    const move = movedNotice({title,subtitle,description,date,body,url:e.url},r,h);
    lifecycle = 'rescheduled';
    kind = 'notice';
    change = {from:date,to:move.to,title,old:true};
    notice('reschedule',move.text,base);
  } else if (control.includes('canceled')) {
    if (status !== 'EventCancelled' || !/ABGESAGT/i.test(subtitle)) fail('contradictory-cancellation');
    lifecycle = 'cancelled';
    notice('cancellation',subtitle+' / Die Veranstaltung wurde abgesagt');
  } else if (status === 'EventCancelled' || /^(?:Verschoben|Verlegt|Abgesagt|Postponed|Cancelled)/i.test(subtitle)) fail('unsupported-occurrence-change');
  const previous = /^Ersatztermin vom (\d{1,2}\.\d{1,2}\.\d{4})\b/.exec(subtitle);
  const chained = /^Ersatztermin vom \d{1,2}\.\d{1,2}\.\d{4} aus der Zitadelle \+ Ersatztermin Tempodrom (\d{1,2}\.\d{1,2}\.\d{4})$/.exec(subtitle);
  if (previous) {
    const from = germanDate((chained ?? previous)[1] ?? '',h);
    if (chained && from >= date) fail('unproven-current-replacement-date');
    change = {from,to:date,title,old:false};
    notice('other',subtitle);
  }
  const paragraphs = r.find(body,n => h.tag(n,'p')).slice(0,6).map(r.clean);
  for (const paragraph of paragraphs) {
    const historical = /^(?:Die Veranstaltung|Das Konzert) wurde vom (\d{1,2}\.\d{1,2}\.\d{4}) auf den (\d{1,2}\.\d{1,2}\.\d{4}) verschoben\./.exec(paragraph);
    if (historical) {
      const from = germanDate(historical[1] ?? '',h);
      const to = germanDate(historical[2] ?? '',h);
      if (change?.old) {
        if (from !== change.from || to !== change.to) fail('conflicting-old-reschedule-notice');
        continue;
      }
      if (to !== date || from >= date || status !== 'EventScheduled') fail('unproven-current-replacement-date');
      notice('other',paragraph);
      change ??= {from,to:date,title,old:false};
    } else if (!change && /^(?:Die Veranstaltung|Das Konzert|Diese Show)\s+(?:wird|wurde|ist)\b.{0,160}\b(?:verlegt|verschoben|abgesagt)\b/i.test(paragraph)) fail('unsupported-occurrence-change');
  }
  const offer = data.offers;
  /** @type {RowFact['availability']} */
  let availability = 'unknown';
  /** @type {string[]} */
  const tickets = [];
  if (offer) {
    if (typeof offer.availability !== 'string' || !/^https?:\/\/schema\.org\/(?:InStock|SoldOut)$/.test(offer.availability) || typeof offer.url !== 'string') return fail('unsupported-offer');
    availability = offer.availability.endsWith('/SoldOut') ? 'sold_out' : 'available';
    tickets.push(safeTicket(offer.url));
  }
  for (const paragraph of r.find(body,n => h.tag(n,'p'))) {
    if (!/\bTickets(?:\s+gibt\s+es|\s+and\s+more\s+information)?\s+(?:here|hier)\s*\.?\s*$/i.test(r.clean(paragraph))) continue;
    for (const a of r.find(paragraph,n => h.tag(n,'a') && Boolean(h.attr(n,'href')) && /^(?:here|hier)\.?$/i.test(r.clean(n)))) tickets.push(safeTicket(h.attr(a,'href') ?? ''));
  }
  if (control.includes('presale') && offer || control.includes('sold') !== (availability === 'sold_out') || (kind === 'notice' || lifecycle === 'cancelled') && availability === 'available') fail('contradictory-change-availability');
  const sourceLabels = [...(control.includes('presale') ? [{field:'presale_notice',value:'Bald im VVK Email-Erinnerung erhalten'}] : []),{field:'source_status',value:data.eventStatus},{field:'subtitle',value:subtitle},...(room ? [{field:'room',value:room}] : []),...Object.entries(offer ?? {}).filter(([key,value]) => ['price','lowPrice','highPrice','priceCurrency','availability'].includes(key) && typeof value === 'string').map(([key,value])=>({field:'offer_'+key,value:String(value)}))];
  const {scope,referenceTime} = context;
  const today = new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Berlin',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(referenceTime));
  const {slots,expanded,relativeDoors} = performanceSlots(body,title,start,end,description,rawHeader,paragraphs,r,h,cards,scope,today);
  if (!usableTitle && (expanded || change)) fail('detail-title-mismatch');
  let detailStartedAt;
  for (const slot of slots) {
    const schedule = expanded ? {show:slot,doors:relativeDoors ? priorHour(slot,relativeDoors) : null,end:null,rawDateText:slot.rawTimeText ?? null} : {...base};
    if (!overlaps(scope,slot.date,schedule.end?.date ?? slot.date)) continue;
    const show = schedule.show;
    if (show && show.time === null && schedule.end?.time === null && kind === 'performance' && lifecycle !== 'cancelled' && show.date < today && today <= schedule.end.date && (scope.kind === 'all-published' || !scope.to || today <= scope.to)) schedule.show = {...show,date:today};
    if (show?.time && fetchedAt && listingUrl === programme && (e.startDate || expanded) && scope.kind === 'date-bounded' && scope.from && scope.from >= today && kind === 'performance' && lifecycle !== 'cancelled' && !notices.length) {
      const start = h.resolveBerlinCivilTime(show.date,show.time).instant;
      if (start && start >= referenceTime && start <= fetchedAt) { detailStartedAt = start; continue; }
    }
    rows.push({kind,title:usableTitle ? title : '',description:description || null,...schedule,...(unusableShowTime ? {unusableShowTime:true} : {}),...(location === building ? {fallbackRoom:building} : {room:location}),lifecycle:unknownStatus ? 'unknown' : lifecycle,availability:unknownStatus ? 'unknown' : availability,sourceLabels,notices,locator:'#event-txt-1',corroboratingUrls:listingUrl === programme ? [programme] : [listingUrl,programme],eventUrl:e.url,detailUrl:e.url,ticketUrls:[...new Set(tickets)].sort(),...(expanded ? {occurrenceKey:`${e.url}|${slot.date}|${slot.time ?? 'date-only'}`} : {occurrenceUrl:e.url})});
  }
  return {rows,related:relatedLinks(body,e.url,change,r,h),change,detailStartedAt};
}

/** @param {TransitionInput} input @param {TransitionHelpers} helpers @returns {TransitionResult} */
export function transition(input, helpers) {
  const { response, context } = input;
  if (response.status !== 200 || !response.contentType?.includes('text/html')) fail('non-html-source-response');
  const doc = helpers.parseHtml(response.body);
  const r = readers(helpers);
  /** @type {TransitionPage} */
  const page = { rows:[], links:[], termination:null, emptyEvidence:false, hydrationMatched:true, scopeProven:true, locationIds:[...context.source.servedLocationIds], evidenceLocator:'#event-txt-1' };
  if (context.kind === 'page' && response.url === programme && input.state === null) {
    const state = readProgramme(doc,r,helpers,context.scope);
    page.links = Object.entries(state.cards).filter(([,card]) => card.required).map(([url]) => detailLink(url));
    page.termination = state.pending ? 'source-end' : 'explicit-empty';
    page.emptyEvidence = !state.pending;
    page.evidenceLocator = '.event-list-program';
    return { state, page };
  }
  if (context.kind !== 'detail' || input.state === null) return fail('unexpected-source-response');
  /** @type {State} */
  const state = JSON.parse(JSON.stringify(input.state));
  const url = detailUrl(response.url);
  const history = state.history[url];
  let card = state.cards[url];
  const entries = structured(doc,helpers);
  const entry = entries[0];
  if (!entry || entries.length !== 1 || entry.url !== url || !(card?.required || history)) return fail('unlinked-or-repeated-detail');
  if (!card && history) {
    const name = helpers.cleanText(helpers.decodeEntities(entry.name));
    if (!entry.startDate || civil(entry.startDate).date !== history.reference.date || name !== history.reference.change.title) fail('linked-history-own-fields-mismatch');
    card = {name,signature:signature(entry,helpers),start:entry.startDate ?? '',end:entry.endDate ?? '',flags:['moved'],badges:[],listedStart:null,listedEnd:null,required:false};
  }
  if (!card) return fail('unlinked-detail');
  const result = readDetail(doc,entry,card,history?.parent ?? programme,r,helpers,context,response.fetchedAt,state.cards);
  if (history) {
    const expected = history.reference.change;
    const actual = result.change;
    if (!actual?.old || actual.from !== expected.from || actual.to !== expected.to || actual.title !== expected.title || !result.related.some(link => link.url === history.parent)) fail('unproven-linked-history-reciprocity');
  }
  if (result.change) state.changes[url] = result.change;
  for (const link of result.related) {
    const other = state.cards[link.url];
    if (other) {
      if (!other.start || civil(other.start).date !== link.date || other.name !== link.change.title) fail('conflicting-current-history-target');
      continue;
    }
    if (!overlaps(context.scope,link.date,link.date)) continue;
    if (history || link.change.old) fail('unclosed-linked-history-route');
    const known = state.history[link.url];
    if (known && JSON.stringify(known.reference) !== JSON.stringify(link)) fail('conflicting-linked-history-reference');
    if (!known) {
      state.history[link.url] = {parent:url,reference:link};
      state.pending++;
      page.links.push(detailLink(link.url));
    }
  }
  state.pending--;
  if (state.pending === 0 && context.scope.kind === 'all-published') {
    const changes = Object.values(state.changes);
    if (changes.some(c => c.old && changes.filter(other => !other.old && other.from === c.from && other.to === c.to && other.title === c.title).length !== 1)) fail('calendar-detail-closure-incomplete');
  }
  page.rows = result.rows;
  if (!page.rows.length && result.detailStartedAt && !page.links.length) page.detailStartedAt = result.detailStartedAt;
  return {state,page};
}
