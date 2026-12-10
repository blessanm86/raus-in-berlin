const noticeStart =
  /^(?:cancelled|canceled|abgesagt|postponed|verschoben|relocated|verlegt|sold out|ausverkauft)\b/i;

/** @param {unknown} value */
function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/** @param {TransitionInput} input @param {TransitionHelpers} helpers @returns {TransitionResult} */
export function transition(input, helpers) {
  const {
    response,
    context: { kind, scope, source, referenceTime },
  } = input;
  if (
    kind !== 'page' ||
    response.url !== source.entryUrls[0] ||
    !/^application\/json(?:;|$)/i.test(response.contentType ?? '') ||
    response.safePaginationHeaders?.link
  )
    throw Error('donau115-programme-representation');
  const berlinDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' });
  if (
    scope.kind !== 'date-bounded' ||
    !scope.from ||
    scope.from < berlinDay.format(Date.parse(referenceTime))
  )
    throw Error('donau115-upcoming-scope-required');

  /** @type {unknown} */
  const data = JSON.parse(response.body);
  if (!data || typeof data !== 'object' || Array.isArray(data) || !Object.keys(data).length)
    throw Error('donau115-programme-inventory');

  /** @type {RowFact[]} */
  const rows = [];
  for (const id of Object.keys(data).sort()) {
    /** @type {unknown} */
    const value = /** @type {Record<string, unknown>} */ (data)[id];
    if (
      !/^[-_0-9A-Za-z]{20}$/.test(id) ||
      !value ||
      typeof value !== 'object' ||
      Array.isArray(value)
    )
      throw Error('donau115-programme-inventory');
    const record = /** @type {Record<string, unknown>} */ (value);
    if (typeof record.live !== 'boolean') throw Error('donau115-programme-inventory');
    if (!record.live) continue;

    const date = text(record.date);
    const parsed = new Date(date);
    const validDay =
      /^\d{4}-\d{2}-\d{2}$/.test(date) &&
      Number.isFinite(parsed.getTime()) &&
      parsed.toISOString().slice(0, 10) === date;
    if (validDay && (date < scope.from || (scope.to && date > scope.to))) continue;

    const title = helpers.decodeEntities(text(record.bandName)).trim();
    const noticeText =
      [
        title,
        ...text(record.description)
          .split('\n')
          .map((line) => line.trim()),
      ].find((line) => noticeStart.test(line)) ?? null;
    const facebook = text(record.facebook);
    // Artist/profile, photo and untyped share links do not identify the show.
    const eventLink = /^(?:https?:\/\/)?(?:www\.)?facebook\.com\/events\//i.test(facebook);
    const eventId = /^(?:https?:\/\/)?(?:www\.)?facebook\.com\/events\/(\d+)\/?(?:[?#]\S*)?$/i.exec(
      facebook,
    )?.[1];
    rows.push({
      locator: `/${id}`,
      nativeId: id,
      title,
      show: { date, time: null },
      rawDateText: date || null,
      room: null,
      eventUrl: eventId
        ? `https://www.facebook.com/events/${eventId}/`
        : eventLink
          ? 'about:invalid'
          : null,
      noticeText,
    });
  }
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
      evidenceLocator: '/',
    },
  };
}
