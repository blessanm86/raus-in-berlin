/** @param {TransitionInput} input @param {TransitionHelpers} helpers @returns {TransitionResult} */
export function transition(input, helpers) {
  const body = input.response.body;
  /** @returns {TransitionResult} */
  const fail = () => ({ state: null, page: { rows: [], links: [], termination: null, emptyEvidence: false, hydrationMatched: false, scopeProven: false, locationIds: [], evidenceLocator: 'programm' } });
  const parts = body.split("<div style='border-bottom:1px solid #cccccc").slice(1);
  if (parts.length === 0) return fail();
  const last = parts[parts.length - 1] || '';
  if (!/(?:\.\s+){2}\.\s*<\/div>/.test(last)) return fail();
  const today = new Date(input.context.referenceTime).toLocaleDateString('en-CA', { timeZone: 'Europe/Berlin' });
  /** @type {RowFact[]} */
  const rows = [];
  let n = 0;
  for (const part of parts) {
    n++;
    const d = /<b>[^<]*?(\d{2})\/(\d{2})\/(\d{4})-(\d{2}:\d{2})?<\/b>/.exec(part);
    const t = /id=td1><b><div >([\s\S]*?)<\/div>/.exec(part);
    if (!d || !t) return fail();
    const title = helpers.cleanText(helpers.decodeEntities(t[1] || ''));
    if (!title) return fail();
    const date = helpers.dateFromParts(d[1] || '', d[2] || '', d[3] || '');
    if (date < today) continue;
    const time = d[4] || null;
    /** @type {RowFact} */
    const row = { title, locator: 'event-block:' + n, rawDateText: helpers.cleanText(helpers.decodeEntities((/<b>([^<]*)<\/b>/.exec(part) || [])[1] || '')), show: { date, time, rawTimeText: time }, room: 'location:monarch' };
    const k = /<a href=(\S+) target=_blank>/.exec(part);
    if (k && k[1]) row.ticketUrls = [helpers.decodeEntities(k[1])];
    rows.push(row);
  }
  return { state: null, page: { rows, links: [], termination: 'source-end', emptyEvidence: false, hydrationMatched: true, scopeProven: true, locationIds: ['location:monarch'], evidenceLocator: 'programm-end-marker' } };
}
