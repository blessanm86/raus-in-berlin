/**
 * @param {any} input
 * @param {any} helpers
 * @returns {any}
 */
export function transition(input, helpers) {
  const body = String(input.response.body);
  const ctx = input.context;
  const ref = ctx.referenceTime;
  const scope = ctx.scope;
  const SEP = `<div style='border-bottom:1px solid #cccccc; padding-left:4px; font-size:14px;'>`;
  /**
   * @param {string} s
   * @returns {string}
   */
  function dec(s) {
    let t = String(s);
    const numRe = /&#([0-9]+);/;
    let nm = numRe.exec(t);
    while (nm) {
      const g = nm[1];
      const rep = g === undefined ? '' : String.fromCharCode(Number(g));
      t = t.slice(0, nm.index) + rep + t.slice(nm.index + nm[0].length);
      nm = numRe.exec(t);
    }
    t = t.replaceAll('&nbsp;', ' ').replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', String.fromCharCode(34)).replaceAll('&amp;', '&');
    t = Array.from(t).map((c) => (c.trim() === '' ? ' ' : c)).join('');
    while (t.indexOf('  ') >= 0) {
      t = t.replaceAll('  ', ' ');
    }
    return t.trim().normalize('NFC');
  }
  const parts = body.split(SEP);
  const headerCount = (body.match(/<b>[^<0-9]*[0-9]{2}[/][0-9]{2}[/][0-9]{4}-[^<]*[<][/]b>/g) || []).length;
  if (parts.length < 2 || headerCount !== parts.length - 1) throw new Error('programme-layout-changed');
  const endIdx = body.lastIndexOf(' . . . </div>');
  const lastIdx = body.lastIndexOf(SEP);
  if (endIdx < 0 || endIdx < lastIdx) throw new Error('programme-layout-changed');
  /** @type {string|null} */
  let from = null;
  /** @type {string|null} */
  let to = null;
  if (scope && scope.kind === 'date-bounded') {
    from = typeof scope.from === 'string' ? scope.from.slice(0, 10) : null;
    to = typeof scope.to === 'string' ? scope.to.slice(0, 10) : null;
  }
  const prevList = ctx.previous && Array.isArray(ctx.previous.observations) ? ctx.previous.observations : [];
  /** @type {any[]} */
  const observations = [];
  for (const seg of parts.slice(1)) {
    const h = /^<b>[^<0-9]*([0-9]{2})[/]([0-9]{2})[/]([0-9]{4})-([0-9]{2}:[0-9]{2})?<[/]b>/.exec(seg);
    const tm = /<td id=td1><b><div >([^]*?)<[/]div>/.exec(seg);
    if (!h || !tm) throw new Error('programme-layout-changed');
    const sd = h[1];
    const sm = h[2];
    const sy = h[3];
    const st = h[4];
    const rawTitle = tm[1];
    if (sd === undefined || sm === undefined || sy === undefined || rawTitle === undefined) throw new Error('programme-layout-changed');
    const title = dec(rawTitle);
    if (!title) throw new Error('programme-layout-changed');
    const dd = Number(sd);
    const mm = Number(sm);
    const yy = Number(sy);
    const leap = (yy % 4 === 0 && yy % 100 !== 0) || yy % 400 === 0;
    const dim = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    const dayMax = dim[mm - 1];
    if (mm < 1 || mm > 12 || dayMax === undefined || dd < 1 || dd > dayMax) throw new Error('programme-layout-changed');
    const localDate = sy + '-' + sm + '-' + sd;
    /** @type {string|null} */
    const localTime = st === undefined || st === '' ? null : st;
    if (localTime) {
      const hh = Number(localTime.slice(0, 2));
      const mi = Number(localTime.slice(3, 5));
      if (hh > 23 || mi > 59) throw new Error('programme-layout-changed');
    }
    if (from && localDate < from) continue;
    if (to && localDate > to) continue;
    const rawText = sd + '/' + sm + '/' + sy + (localTime ? '-' + localTime : '');
    const head0 = seg.split('<table>')[0];
    const head = head0 === undefined ? '' : head0;
    /** @type {string[]} */
    const ticketUrls = [];
    const re = /<a href=([^ >]+)[^>]*>([^<]*)<[/]a>/g;
    let m = re.exec(head);
    while (m) {
      const raw = m[1];
      const label = m[2];
      if (raw !== undefined && label !== undefined && label.trim() === 'Ticket Vorverkauf') {
        let u = raw;
        if (u.length > 1 && (u.charCodeAt(0) === 34 || u.charCodeAt(0) === 39)) u = u.slice(1);
        const lc = u.charCodeAt(u.length - 1);
        if (u.length > 0 && (lc === 34 || lc === 39)) u = u.slice(0, -1);
        u = u.replaceAll('&amp;', '&');
        if (/^https?:[/][/]/.test(u) && ticketUrls.indexOf(u) < 0) ticketUrls.push(u);
      }
      m = re.exec(head);
    }
    const occurrenceKey = JSON.stringify([localDate, title]);
    let firstSeenAt = ref;
    for (const p of prevList) {
      if (p && p.identity && p.identity.occurrenceKey === occurrenceKey && typeof p.firstSeenAt === 'string') {
        firstSeenAt = p.firstSeenAt;
        break;
      }
    }
    const lifecycle = 'scheduled';
    const availability = 'unknown';
    observations.push({
      schemaVersion: 1,
      id: 'observation:' + helpers.sha256(ctx.source.id + '|' + occurrenceKey),
      identity: {
        sourceId: ctx.source.id,
        nativePerformanceId: null,
        productionId: null,
        occurrenceKey: occurrenceKey,
        keyStrength: 'fallback',
        aliases: []
      },
      eventUrl: input.response.url,
      detailUrl: null,
      ticketUrls: ticketUrls,
      facts: {
        title: title,
        description: null,
        kind: 'performance',
        lifecycle: lifecycle,
        availability: availability,
        locationIds: ['location:monarch'],
        notices: [],
        sourceLabels: [],
        schedule: {
          rawDateText: rawText,
          doors: null,
          end: null,
          show: {
            rawText: rawText,
            localDate: localDate,
            localTime: localTime,
            timezone: 'Europe/Berlin',
            offset: null,
            instant: null,
            interpretation: 'Official programme heading',
            resolution: localTime ? 'unresolved' : 'date_only'
          }
        }
      },
      evidence: [
        {
          sourceId: ctx.source.id,
          runId: ctx.runId,
          captureHash: input.response.captureHash,
          url: input.response.url,
          locator: 'programme-row:' + localDate + ':' + title,
          excerpt: null
        }
      ],
      payloadHash: helpers.sha256(JSON.stringify([title, rawText, ticketUrls, lifecycle, availability])),
      firstSeenAt: firstSeenAt,
      lastSeenAt: ref,
      lastConfirmedAt: ref,
      lastConfirmedRunId: ctx.runId
    });
  }
  if (observations.length === 0) throw new Error('programme-layout-changed');
  return {
    state: input.state,
    page: {
      observations: observations,
      links: [],
      termination: 'source-end',
      emptyEvidence: false,
      hydrationMatched: true,
      scopeProven: true,
      locationIds: ['location:monarch'],
      evidenceLocator: 'programme-end'
    }
  };
}
