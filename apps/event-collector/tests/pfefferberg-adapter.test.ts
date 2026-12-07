import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import {
  RunIdSchema,
  SourceOccurrenceSchema,
  type SourceOutcome,
  type CollectionScope,
} from '@raus-in-berlin/events';
import {
  pfefferbergRegistry,
  THEATERSAAL,
  GLASPALAST,
  BUILDING,
} from '../src/venues/pfefferberg-theater/definition.js';
import {
  createPfefferbergParser,
  collectPfefferbergSource,
  pfefferbergAdapter,
} from '../src/venues/pfefferberg-theater/adapter.js';
import {
  hash,
  document,
  civilTime,
  occurrenceURL,
} from '../src/venues/pfefferberg-theater/html.js';
import {
  parseCard,
  retiredSelectedSlot,
  type Card,
} from '../src/venues/pfefferberg-theater/normalize.js';
const load = (name: string) =>
  JSON.parse(
    readFileSync(new URL('./fixtures/pfefferberg-audit/' + name, import.meta.url), 'utf8'),
  );
interface Row {
  id: string;
  productionId: string;
  occurrenceId: string;
  url: string;
  localDate: string;
  localTime: string;
  title: string;
  literalClassLabels: { slug: string; display: string | null }[];
}
interface Detail {
  url: string;
  expected: { occurrenceId: string; calendarURL: string };
  fragments: { html: string }[];
}
const inventory = load('inventory.json') as {
  calendars: { url: string; heading: string; cards: Row[] }[];
};
const examples = load('examples.json') as { details: Detail[] };
const programmeNav = (
  load('context.json') as { contexts: { kind: string; html: string }[] }
).contexts.find((c) => c.kind === 'navigation')!.html;
const timestamp = '2026-10-28T05:10:11.441Z';
const runId = RunIdSchema.parse('run:pfefferberg-fixture');
const scope: CollectionScope = { kind: 'all-published' };
const escape = (value: string) =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
const rows = inventory.calendars
  .flatMap((c) => c.cards)
  .filter((c) => examples.details.some((d) => d.url === c.url));
function cardHTML(row: Row) {
  return `<div class="event eventyear-${row.localDate.slice(0, 4)} eventmonth-${Number(row.localDate.slice(5, 7))} eventday-${Number(row.localDate.slice(8))} eventid-${row.productionId} ${row.literalClassLabels.map((l) => l.slug).join(' ')}" id="${row.id}" data-searchid="${row.productionId}"><a href="${escape(row.url)}"><h3>${escape(row.title)}</h3><p class="big time">${row.localTime}</p></a></div>`;
}
function calendarHTML(url: string, selected = rows) {
  const calendar = inventory.calendars.find((c) => c.url === url)!;
  const members = selected.filter((r) => new URL(r.url).pathname.startsWith(new URL(url).pathname));
  const labels = new Map(
    members.flatMap((r) =>
      r.literalClassLabels.map((l) => [l.slug.slice('eventcat-'.length), l.display!] as const),
    ),
  );
  return `<html><body><nav>${programmeNav}</nav><main><h4>${calendar.heading}</h4><div class="content-calendar"><div class="month-switch" id="month-switch-2027-5"><a class="month-trigger" data-year="2027" data-month="5">Mai 2027</a></div></div><select>${[...labels].map(([value, label]) => `<option value="${escape(value)}">${escape(label)}</option>`).join('')}</select>${members.map(cardHTML).join('')}</main></body></html>`;
}
/** Original detail field excerpts; synthetic responsive envelope and description, never a live/full-source claim. */
function detailHTML(detail: Pick<Detail, 'fragments'>) {
  const fragments = detail.fragments.map((f) => f.html);
  const canonical = fragments.find((f) => f.startsWith('<link'))!;
  const json = fragments.find((f) => f.startsWith('<script'))!;
  const title = fragments.find((f) => f.startsWith('<h4'))!;
  const date = fragments.find((f) => f.startsWith('<p'))!;
  const status = fragments.find((f) => f.startsWith('<h3')) ?? '';
  const ticket = fragments.find((f) => f.startsWith('<a')) ?? '';
  const copy = `<div class="event-detail"><div>${status}${title}${date}${ticket}<p>Explicitly synthetic unit-fixture description.</p></div></div>`;
  return `<html><head>${canonical}${json}</head><body><main>${copy}${copy}</main></body></html>`;
}
const response = (url: string, html: string) => ({
  url,
  status: 200,
  contentType: 'text/html',
  body: Buffer.from(html),
  attempts: 1,
  capture: { sha256: hash(html), bodyPath: '/ignored/body', provenancePath: '/ignored/provenance' },
});
function runtime(
  options: {
    mutate?: (url: string, html: string) => string;
    failId?: string;
    previous?: ReadonlyMap<string, SourceOutcome>;
    aliases?: Readonly<Record<string, string>>;
  } = {},
) {
  const calls: string[] = [];
  return {
    calls,
    services: {
      clock: () => timestamp,
      referenceTime: timestamp,
      ...(options.previous ? { previousSources: options.previous } : {}),
      transport: {
        async get(url: string) {
          calls.push(url);
          if (options.failId && new URL(url).searchParams.get('eventdate_id') === options.failId)
            throw Error('synthetic missing detail');
          const body = new URL(url).search
            ? detailHTML(examples.details.find((d) => d.url === (options.aliases?.[url] ?? url))!)
            : calendarHTML(url);
          return response(url, options.mutate?.(url, body) ?? body);
        },
      },
    },
  };
}
const semantic = (result: Awaited<ReturnType<typeof pfefferbergAdapter.collect>>) =>
  result.sources.flatMap((s) =>
    s.observations.map((o) => [
      o.id,
      o.identity,
      o.payloadHash,
      { ...o.facts, notices: o.facts.notices.map(({ evidence, ...note }) => note) },
    ]),
  );
it('collects the Glaspalast underscore occurrence without fetching the out-of-scope card', async () => {
  // Calendar fields from the official listing; detail synthesized because the failed run never fetched it.
  const fixture = load('underscore-occurrence.json') as { rows: Row[]; detailFragments: string[] };
  const source = pfefferbergRegistry.sources.find((s) => s.servedLocationIds.includes(GLASPALAST))!;
  const entry = source.entryUrls[0]!;
  const detail = fixture.rows[0]!.url;
  const bodies = new Map([
    [entry, calendarHTML(entry, fixture.rows)],
    [detail, detailHTML({ fragments: fixture.detailFragments.map((html) => ({ html })) })],
  ]);
  const calls: string[] = [];
  const outcome = await collectPfefferbergSource(
    { runId, scope: { kind: 'date-bounded', from: '2027-02-07', to: '2027-02-07' } },
    source,
    {
      clock: () => '2026-12-04T18:42:28.431Z',
      transport: {
        async get(url) {
          calls.push(url);
          const body = bodies.get(url);
          if (!body) throw new Error(`Unexpected request: ${url}`);
          return response(url, body);
        },
      },
    },
  );
  expect(outcome.status, JSON.stringify(outcome.diagnostics)).toBe('success');
  expect(outcome.scopeComplete).toBe(true);
  expect(outcome.observations).toMatchObject([
    {
      identity: { nativePerformanceId: 'eventdate:36326', productionId: '36325' },
      eventUrl: detail,
      facts: { locationIds: [GLASPALAST] },
    },
  ]);
  expect(calls).toEqual([entry, detail]);
});
describe('Pfefferberg deterministic adapter — controlled synthetic envelope graph', () => {
  it('accepts complete three-source eleven-detail closure without default registration or inference', async () => {
    const f = runtime();
    const result = await pfefferbergAdapter.collect({ runId, scope }, f.services);
    expect(result.disposition, JSON.stringify(result.sources.map((s) => s.diagnostics))).toBe(
      'accepted',
    );
    expect(result.sources.map((s) => s.observations.length)).toEqual([7, 3, 1]);
    expect(f.calls).toHaveLength(14);
    expect(result.sources[2]!.observations[0]!.ticketUrls).toEqual([]);
    expect(
      result.sources[0]!.observations.every((o) => o.facts.locationIds[0] === THEATERSAAL),
    ).toBe(true);
    expect(
      result.sources[1]!.observations.every((o) => o.facts.locationIds[0] === GLASPALAST),
    ).toBe(true);
    expect(result.sources[2]!.observations[0]!.facts.locationIds).toEqual([BUILDING]);
    expect(
      result.sources
        .flatMap((s) => s.observations)
        .every(
          (o) =>
            o.identity.keyStrength === 'native_performance_id' &&
            o.facts.schedule.doors === null &&
            o.facts.schedule.end === null,
        ),
    ).toBe(true);
  });
  it('diagnoses nine malformed JSON blocks while promoting only independently grounded HTML', async () => {
    const f = runtime();
    const result = await pfefferbergAdapter.collect({ runId, scope }, f.services);
    expect(
      result.sources
        .flatMap((s) => s.diagnostics)
        .filter((d) => d.code === 'malformed-jsonld-html-fallback'),
    ).toHaveLength(9);
    expect(result.disposition).toBe('accepted');
  });
  it('keeps native occurrence identity and payload semantics stable on repeat', async () => {
    const f = runtime();
    const first = await pfefferbergAdapter.collect({ runId, scope }, f.services);
    const next = runtime({ previous: new Map(first.sources.map((s) => [s.sourceId, s])) });
    const repeat = await pfefferbergAdapter.collect(
      { runId: RunIdSchema.parse('run:pfefferberg-repeat'), scope },
      next.services,
    );
    expect(repeat.disposition).toBe('accepted');
    expect(semantic(repeat)).toEqual(semantic(first));
  });
  it('retains November2027 beyond the synthetic May navigation end and same-production dates/times', async () => {
    const result = await pfefferbergAdapter.collect({ runId, scope }, runtime().services);
    const observations = result.sources.flatMap((s) => s.observations);
    expect(
      observations.find((o) => o.identity.nativePerformanceId === 'eventdate:32252')!.facts.schedule
        .show!.localDate,
    ).toBe('2027-11-23');
    expect(
      observations
        .filter((o) => o.identity.productionId === '26160')
        .map((o) => o.facts.schedule.show!.localDate),
    ).toEqual(['2026-10-29', '2026-10-30']);
    expect(
      observations
        .filter((o) => o.facts.title === 'Dinner for One')
        .map((o) => o.facts.schedule.show!.localTime),
    ).toEqual(['15:30', '17:00']);
    expect(new Set(observations.map((o) => o.id)).size).toBe(11);
    expect(
      observations.every((o) => o.eventUrl.includes('eventdate_id=') && o.detailUrl === o.eventUrl),
    ).toBe(true);
  });
  it('preserves visible cancellation/sold-out over generic metadata while malformed normal status remains unknown', async () => {
    const result = await pfefferbergAdapter.collect({ runId, scope }, runtime().services);
    const rows = result.sources[0]!.observations;
    expect(
      rows.find((o) => o.identity.nativePerformanceId === 'eventdate:32536')!.facts,
    ).toMatchObject({ lifecycle: 'cancelled', availability: 'unknown' });
    expect(
      rows.find((o) => o.identity.nativePerformanceId === 'eventdate:29935')!.facts,
    ).toMatchObject({ lifecycle: 'unknown', availability: 'sold_out' });
    expect(
      rows.find((o) => o.identity.nativePerformanceId === 'eventdate:31343')!.facts,
    ).toMatchObject({ lifecycle: 'unknown', availability: 'unknown' });
  });
  it('lets explicit visible cancellation override valid stale Scheduled/InStock data', async () => {
    const f = runtime({
      mutate: (url, html) =>
        url.includes('eventdate_id=27910')
          ? html.replaceAll('<h4', '<h3>+++ Abgesagt +++</h3><h4')
          : html,
    });
    const result = await pfefferbergAdapter.collect({ runId, scope }, f.services);
    expect(result.disposition).toBe('accepted');
    expect(
      result.sources[0]!.observations.find(
        (o) => o.identity.nativePerformanceId === 'eventdate:27910',
      )!.facts,
    ).toMatchObject({ lifecycle: 'cancelled', availability: 'unknown' });
  });
  it.each(['title', 'date', 'url'])(
    'isolates a missing %s without discarding the calendar',
    async (gap) => {
      const fixture = load('missing-title.json') as {
        occurrenceId: string;
        literalNotice: string;
        acceptedWithDrop: number;
        acceptedWithoutDrop: number;
        unusableClock: string;
      };
      const row = rows.find((r) => r.occurrenceId === fixture.occurrenceId)!;
      const f = runtime({
        mutate: (url, html) => {
          if (url === row.url) {
            if (gap === 'date')
              return html
                .replaceAll(/<p style="color:#e5213a;"><strong>[^<]+Uhr<\/strong><br><\/p>/g, '')
                .replace(/"startDate": "[^"]+",/, '');
            return html
              .replaceAll(/(<h4[^>]*>).*?(<\/h4>)/gs, '$1$2')
              .replace(/("name": )"[^"]*"/, '$1""');
          }
          const original = cardHTML(row);
          return html.replace(
            original,
            gap === 'date'
              ? original.replace(/ eventyear-\d+/, '')
              : gap === 'url'
                ? original
                    .replace(`href="${escape(row.url)}"`, '')
                    .replace(`>${row.localTime}</p>`, `>${fixture.unusableClock}</p>`)
                : original.replace(`<h3>${escape(row.title)}</h3>`, '<h3></h3>'),
          );
        },
      });
      const result = await pfefferbergAdapter.collect({ runId, scope }, f.services);
      expect(result.disposition).toBe('accepted');
      const kept = result.sources.flatMap((s) => s.observations);
      if (gap === 'url') {
        expect(f.calls).not.toContain(row.url);
        expect(kept).toHaveLength(fixture.acceptedWithoutDrop);
        expect(
          kept.find((o) => o.identity.nativePerformanceId === `eventdate:${row.occurrenceId}`),
        ).toMatchObject({
          eventUrl: inventory.calendars.find((c) => c.cards.some((r) => r.url === row.url))!.url,
          detailUrl: null,
          facts: { schedule: { show: { localDate: row.localDate, localTime: null } } },
        });
        return;
      }
      expect(kept).toHaveLength(fixture.acceptedWithDrop);
      expect(kept.some((o) => o.eventUrl === row.url)).toBe(false);
      const diagnostics = result.sources.flatMap((s) => s.diagnostics);
      expect(diagnostics.filter((d) => d.code === `row-dropped-missing-${gap}`)).toEqual([
        expect.objectContaining({
          evidence: [expect.objectContaining({ url: row.url, locator: 'row:1' })],
        }),
      ]);
      expect(diagnostics).toContainEqual(
        expect.objectContaining({
          code: 'dropped-row-status-notice',
          message: fixture.literalNotice,
        }),
      );
      const control = await pfefferbergAdapter.collect({ runId, scope }, runtime().services);
      expect(control.disposition).toBe('accepted');
      expect(control.sources.flatMap((s) => s.observations)).toHaveLength(
        fixture.acceptedWithoutDrop,
      );
      expect(
        control.sources
          .flatMap((s) => s.diagnostics)
          .some((d) => d.code === 'row-dropped-missing-title'),
      ).toBe(false);
    },
  );
  it('keeps an agreeing unrecognized status heading and the selected time', async () => {
    const badge = readFileSync(
      new URL('./fixtures/pfefferberg-audit/unknown-badge.html', import.meta.url),
      'utf8',
    );
    const f = runtime({
      mutate: (url, html) =>
        new URL(url).searchParams.get('eventdate_id') === '27910'
          ? html.replaceAll('<h4', `${badge}<h4`)
          : html,
    });
    const out = await pfefferbergAdapter.collect({ runId, scope }, f.services);
    expect(out.disposition).toBe('accepted');
    const source = out.sources[0]!;
    expect(
      source.observations.find((o) => o.identity.nativePerformanceId === 'eventdate:27910')?.facts,
    ).toMatchObject({
      lifecycle: 'unknown',
      availability: 'unknown',
      schedule: { show: { localDate: '2026-10-29', localTime: '20:00' } },
      notices: [{ kind: 'other', text: '+++ Sonderhinweis +++' }],
    });
    expect(source.diagnostics).toContainEqual(
      expect.objectContaining({
        code: 'unrecognized-status-notice',
        evidence: [expect.objectContaining({ locator: expect.stringContaining('27910') })],
      }),
    );
    const before = await pfefferbergAdapter.collect({ runId, scope }, runtime().services);
    const repeat = await pfefferbergAdapter.collect(
      { runId, scope },
      { ...f.services, previousSources: new Map(before.sources.map((s) => [s.sourceId, s])) },
    );
    expect(repeat.disposition).toBe('accepted');
    expect(repeat.sources[0]!.diagnostics.map((d) => d.code)).toContain('optional-field-loss');
  });
  it('does not interpret biography moves/statuses or hidden headings as event notices', async () => {
    const f = runtime({
      mutate: (_url, html) =>
        html
          .replaceAll(
            'Explicitly synthetic unit-fixture description.',
            'Verlegt bei Example Publishing; their biography mentions sold-out tours and cancelled rehearsals.',
          )
          .replaceAll('<h4', '<div hidden><h3>+++ Abgesagt +++</h3></div><h4'),
    });
    const result = await pfefferbergAdapter.collect({ runId, scope }, f.services);
    expect(
      result.sources[0]!.observations.find(
        (o) => o.identity.nativePerformanceId === 'eventdate:27910',
      )!.facts.notices,
    ).toEqual([]);
    expect(result.disposition).toBe('accepted');
  });
  it('rejects conflicting responsive cancellation/availability headings without combining them', async () => {
    const f = runtime({
      mutate: (url, html) => {
        if (!url.includes('eventdate_id=27910')) return html;
        const first = html.replace('<h4', '<h3>+++ Abgesagt +++</h3><h4');
        const at = first.lastIndexOf('<h4');
        return first.slice(0, at) + '<h3>+++ Ausverkauft +++</h3>' + first.slice(at);
      },
    });
    const result = await pfefferbergAdapter.collect({ runId, scope }, f.services);
    expect(result.disposition).toBe('quarantined');
    expect(
      result.sources[0]!.diagnostics.some((d) => d.code === 'responsive-status-conflict'),
    ).toBe(true);
  });
  it('normalizes reviewed status marker spacing and case across responsive copies', async () => {
    const f = runtime({
      mutate: (url, html) =>
        url.includes('eventdate_id=32536')
          ? html.replace('+++ Abgesagt +++', '+++ABGESAGT+++')
          : html,
    });
    const result = await pfefferbergAdapter.collect({ runId, scope }, f.services);
    expect(result.disposition).toBe('accepted');
    expect(
      result.sources[0]!.observations.find(
        (o) => o.identity.nativePerformanceId === 'eventdate:32536',
      )!.facts.lifecycle,
    ).toBe('cancelled');
  });
  it('preserves source-supported same-copy cancellation and sold-out as separate dimensions', async () => {
    const f = runtime({
      mutate: (url, html) =>
        url.includes('eventdate_id=27910')
          ? html.replaceAll('<h4', '<h3>+++ Abgesagt +++</h3><h3>+++ Ausverkauft +++</h3><h4')
          : html,
    });
    const result = await pfefferbergAdapter.collect({ runId, scope }, f.services);
    expect(result.disposition).toBe('accepted');
    expect(
      result.sources[0]!.observations.find(
        (o) => o.identity.nativePerformanceId === 'eventdate:27910',
      )!.facts,
    ).toMatchObject({ lifecycle: 'cancelled', availability: 'sold_out' });
  });
  it.each([
    scope,
    { kind: 'date-bounded', from: '2026-10-29', to: '2026-10-29' } as CollectionScope,
  ])(
    'quarantines cross-calendar native ID conflicts even outside bounded output',
    async (requestedScope) => {
      const original = examples.details.find((d) => d.expected.occurrenceId === '33698')!.url;
      const alias = original.replace('33698', '27910');
      const f = runtime({
        aliases: { [alias]: original },
        mutate: (url, html) =>
          url === inventory.calendars[1]!.url ? html.replaceAll('33698', '27910') : html,
      });
      const result = await pfefferbergAdapter.collect({ runId, scope: requestedScope }, f.services);
      expect(result.disposition).toBe('quarantined');
      expect(result.acceptedPartitions).toEqual([]);
      expect(
        result.reasons.some((d) => d.code === 'cross-calendar-native-occurrence-conflict'),
      ).toBe(true);
    },
  );
  it('quarantines complete provider if a required late detail fails, preserving earlier source candidates', async () => {
    const result = await pfefferbergAdapter.collect(
      { runId, scope },
      runtime({ failId: '32252' }).services,
    );
    expect(result.disposition).toBe('quarantined');
    expect(result.acceptedPartitions).toEqual([]);
    expect(result.sources[0]!.observations).toHaveLength(6);
    expect(result.sources[0]!.scopeComplete).toBe(false);
    expect(result.sources[1]!.status).toBe('success');
  });
  it('quarantines unsupported explicit place while retaining the candidate and literal evidence', async () => {
    const f = runtime({
      mutate: (url, html) =>
        url.includes('eventdate_id=27910')
          ? html.replaceAll('"name": "Pfefferberg Theater"', '"name": "Other venue"')
          : html,
    });
    const result = await pfefferbergAdapter.collect({ runId, scope }, f.services);
    expect(result.disposition).toBe('quarantined');
    expect(
      result.sources[0]!.observations.find(
        (o) => o.identity.nativePerformanceId === 'eventdate:27910',
      )!.facts.locationIds,
    ).toEqual([]);
  });
  it('retains an explicit outward move heading conservatively without assigning the old room', async () => {
    const f = runtime({
      mutate: (url, html) =>
        url.includes('eventdate_id=27910')
          ? html.replaceAll('<h4', '<h3>+++ Verlegt ins Lido +++</h3><h4')
          : html,
    });
    const result = await pfefferbergAdapter.collect({ runId, scope }, f.services);
    expect(result.disposition).toBe('quarantined');
    const row = result.sources[0]!.observations.find(
      (o) => o.identity.nativePerformanceId === 'eventdate:27910',
    )!;
    expect(row.facts.locationIds).toEqual([]);
    expect(row.facts.notices.some((n) => n.kind === 'relocation' && n.text.includes('Lido'))).toBe(
      true,
    );
  });
  it('inventories all identities but fetches details only within the requested bounds', async () => {
    const f = runtime();
    const result = await pfefferbergAdapter.collect(
      { runId, scope: { kind: 'date-bounded', from: '2026-10-29', to: '2026-10-29' } },
      f.services,
    );
    expect(result.disposition).toBe('accepted');
    expect(result.sources.map((s) => s.observations.length)).toEqual([1, 0, 0]);
    expect(f.calls).toHaveLength(4);
    expect(result.sources.slice(1).every((s) => s.partitions[0]!.emptyEvidence.length > 0)).toBe(
      true,
    );
  });
  it('proves an empty requested range from a nonempty complete source graph', async () => {
    const result = await pfefferbergAdapter.collect(
      { runId, scope: { kind: 'date-bounded', from: '2029-01-01', to: null } },
      runtime().services,
    );
    expect(result.disposition).toBe('accepted');
    expect(
      result.sources.every(
        (s) => s.observations.length === 0 && s.partitions[0]!.emptyEvidence.length > 0,
      ),
    ).toBe(true);
  });
  it('retains candidates but quarantines valid JSON with unsupported domain shape', async () => {
    const f = runtime({
      mutate: (url, html) =>
        url.includes('eventdate_id=27910')
          ? html.replace('"@type": "Event"', '"@type": "Unsupported"')
          : html,
    });
    const result = await pfefferbergAdapter.collect({ runId, scope }, f.services);
    expect(result.disposition).toBe('quarantined');
    expect(result.sources[0]!.observations).toHaveLength(7);
    expect(
      result.sources[0]!.diagnostics.some((d) => d.code === 'unsupported-jsonld-candidate-only'),
    ).toBe(true);
  });
  it('drops a mismatching valid JSON event name rather than trusting its status metadata', async () => {
    const f = runtime({
      mutate: (url, html) =>
        url.includes('eventdate_id=27910')
          ? html.replace(
              '"name": "Barbaren Barbies - A wild women circus"',
              '"name": "Unrelated event"',
            )
          : html,
    });
    const result = await pfefferbergAdapter.collect({ runId, scope }, f.services);
    expect(result.disposition).toBe('accepted');
    expect(result.sources[0]!.diagnostics).toContainEqual(
      expect.objectContaining({ code: 'row-dropped-missing-title' }),
    );
  });
  it('warns about optional known-field loss after formerly valid metadata becomes malformed', async () => {
    const first = await pfefferbergAdapter.collect({ runId, scope }, runtime().services);
    const f = runtime({
      previous: new Map(first.sources.map((s) => [s.sourceId, s])),
      mutate: (url, html) =>
        url.includes('eventdate_id=27910')
          ? html.replace('"description": "', '"description": "\n')
          : html,
    });
    const result = await pfefferbergAdapter.collect({ runId, scope }, f.services);
    expect(result.disposition).toBe('accepted');
    expect(result.sources[0]!.diagnostics.some((d) => d.code === 'optional-field-loss')).toBe(true);
  });
  it('blocks normalized count collapse against matching successful bounded baseline', async () => {
    const bounded: CollectionScope = { kind: 'date-bounded', from: '2026-10-29', to: '2026-10-29' };
    const first = await pfefferbergAdapter.collect({ runId, scope: bounded }, runtime().services);
    const source = first.sources[0]!;
    source.observations = Array.from({ length: 11 }, (_, i) =>
      SourceOccurrenceSchema.parse({
        ...source.observations[0],
        id: `observation:pfefferberg-prior-${i}`,
        identity: {
          ...source.observations[0]!.identity,
          occurrenceKey: `native:old-${i}`,
          nativePerformanceId: `old-${i}`,
        },
      }),
    );
    source.partitions[0]!.recordCount = 11;
    const result = await pfefferbergAdapter.collect(
      { runId, scope: bounded },
      runtime({ previous: new Map([[source.sourceId, source]]) }).services,
    );
    expect(result.disposition).toBe('quarantined');
    expect(
      result.sources[0]!.diagnostics.some((d) => d.code === 'normalized-count-drop-review'),
    ).toBe(true);
  });
});
describe('Pfefferberg parser rejects layout/identity failures without inventing completion', () => {
  const source = pfefferbergRegistry.sources[0]!;
  const entry = source.entryUrls[0]!;
  it.each([
    [
      'changed seasonal programme route',
      (s: string) =>
        s.replace('/spielplan/maerchenimglaspalast26_27/', '/spielplan/maerchenimglaspalast27_28/'),
    ],
    [
      'additional unreviewed calendar',
      (s: string) =>
        s.replace(
          '<li class="spacer">',
          '<li><a href="/spielplan/new-calendar/">New calendar</a></li><li class="spacer">',
        ),
    ],
    ['truncation', (s: string) => s.replace('</html>', '')],
    ['missing collection', (s: string) => s.replace('class="content-calendar"', 'class="changed"')],
    [
      'remote next month',
      (s: string) => s.replace('class="month-trigger"', 'href="?month=6" class="month-trigger"'),
    ],
    ['missing advertised target', (s: string) => s.replace('data-month="5"', 'data-month="6"')],
    [
      'duplicate query identity',
      (s: string) => s.replace('eventdate_id=32536', 'eventdate_id=32536&amp;eventdate_id=32536'),
    ],
    ['card/query mismatch', (s: string) => s.replace('eventdate_id=32536', 'eventdate_id=999999')],
  ])('rejects %s', (name, mutate) => {
    const parser = createPfefferbergParser(source, runId, timestamp);
    expect(() => parser.parse(response(entry, mutate(calendarHTML(entry)))), name).toThrow();
    expect(parser.closure()).toBe(false);
  });
  it('accepts the audited dot-containing Jade production slug without dropping identity query', () => {
    const row = inventory.calendars[0]!.cards.find((c) => c.occurrenceId === '31580')!;
    const parser = createPfefferbergParser(source, runId, timestamp);
    const result = parser.parse(response(entry, calendarHTML(entry, [row])));
    expect(result.links[0]!.url).toBe(row.url);
  });
  it('validates route and authority independently of the production slug', () => {
    expect(occurrenceURL('Überraschung_002!/?eventdate_id=31580', entry)).toEqual({
      url: entry + '%C3%9Cberraschung_002!/?eventdate_id=31580',
      id: '31580',
    });
    for (const invalid of [
      'https://elsewhere.invalid/spielplan/kalender/Event/?eventdate_id=31580',
      entry.replace('https://', 'https://user:pass@') + 'Event/?eventdate_id=31580',
      'Event/?eventdate_id=31580#',
      '../Event/?eventdate_id=31580',
      'Event/?eventdate_id=31580&eventdate_id=31581',
    ])
      expect(() => occurrenceURL(invalid, entry), invalid).toThrow();
  });
  it('does not accept unexplained empty calendar', () => {
    const parser = createPfefferbergParser(source, runId, timestamp);
    expect(() => parser.parse(response(entry, calendarHTML(entry, [])))).toThrow(
      'unproven-empty-calendar',
    );
  });
  it('detects conflicting repeated native claims and exact harmless duplicate cards', () => {
    const html = calendarHTML(entry);
    const card = cardHTML(rows[0]!);
    const parser = createPfefferbergParser(source, runId, timestamp);
    const result = parser.parse(response(entry, html.replace('</main>', card + '</main>')));
    expect(parser.discoveredCount).toBe(7);
    expect(parser.duplicateCount).toBe(1);
    expect(result.links).toHaveLength(7);
    const changed = card.replace('eventday-28', 'eventday-29');
    expect(() =>
      createPfefferbergParser(source, runId, timestamp).parse(
        response(entry, html.replace('</main>', changed + '</main>')),
      ),
    ).toThrow('conflicting-repeated-card');
  });
  it('preserves explicit Berlin overlap/gap uncertainty without inventing offset', () => {
    expect(civilTime('2026-10-25', '02:30', 'source literal').resolution).toBe('ambiguous');
    expect(civilTime('2026-03-29', '02:30', 'source literal').resolution).toBe('nonexistent');
  });
  it('keeps source caps incomplete instead of treating them as end', async () => {
    const f = runtime();
    const result = await collectPfefferbergSource({ runId, scope }, source, f.services, {
      maxRequests: 1,
    });
    expect(result.status).not.toBe('success');
    expect(result.scopeComplete).toBe(false);
  });
  it.each([
    [
      'selected copy',
      (s: string) => s.replace('Do, 29.10.2026 20:00 Uhr', 'Fr, 30.10.2026 20:00 Uhr'),
    ],
    [
      'JSON selected date',
      (s: string) => s.replace('2026-10-29T20:00:00+01:00', '2026-10-30T20:00:00+01:00'),
    ],
    [
      'wrong offset',
      (s: string) => s.replace('2026-10-29T20:00:00+01:00', '2026-10-29T20:00:00+02:00'),
    ],
  ])('drops only the row with an inconsistent %s', async (_name, mutate) => {
    const f = runtime({
      mutate: (url, html) => (url.includes('eventdate_id=27910') ? mutate(html) : html),
    });
    const result = await pfefferbergAdapter.collect({ runId, scope }, f.services);
    expect(result.disposition).toBe('accepted');
    expect(result.sources[0]!.observations).toHaveLength(6);
    expect(
      result.sources[0]!.observations.map((o) => o.identity.nativePerformanceId),
    ).not.toContain('eventdate:27910');
    expect(result.sources[0]!.diagnostics).toContainEqual(
      expect.objectContaining({
        code: 'row-dropped-missing-date',
        evidence: [expect.objectContaining({ url: expect.stringContaining('eventdate_id=27910') })],
      }),
    );
  });
  it('quarantines systemic selected-detail row loss even with otherwise complete calendars', async () => {
    const failures = new Set(
      rows
        .filter((row) => row.url.startsWith(inventory.calendars[0]!.url))
        .slice(0, 3)
        .map((row) => row.url),
    );
    const f = runtime({
      mutate: (url, html) =>
        failures.has(url) ? html.replaceAll('class="event-detail"', 'class="unrecognized"') : html,
    });
    const result = await pfefferbergAdapter.collect({ runId, scope }, f.services);
    expect(result.sources[0]!.scopeComplete).toBe(true);
    expect(result.sources[0]!.observations).toHaveLength(4);
    expect(
      result.sources[0]!.diagnostics.filter((d) => d.code === 'row-dropped-missing-title'),
    ).toHaveLength(3);
    expect(result.reasons).toContainEqual(
      expect.objectContaining({ code: 'row-drop-limit-exceeded' }),
    );
    expect(result.disposition).toBe('quarantined');
    expect(result.acceptedPartitions).toEqual([]);
  });
});

const retiredFixture = load('retired-slots-2026-11-15.json') as {
  cases: {
    url: string;
    sourceId: string;
    captureHash: string;
    card: Card;
    canonical: string[];
    wrappers: string[][];
  }[];
};
const retiredHTML = (f: (typeof retiredFixture.cases)[number]) =>
  `<html><head>${f.canonical.join('')}</head><body><main>${f.wrappers.map((fields) => `<div class="event-detail">${fields.join('')}</div>`).join('')}</main></body></html>`;
it.each(['retired', 'missing', 'disagreeing'])(
  'collects the Glaspalast incident graph with a %s past detail response',
  async (scenario) => {
    // Native field projections replayed in the existing synthetic calendar/detail envelopes.
    const fixture = load('retired-glaspalast-2026-12-05.json') as {
      captureTime: string;
      date: string;
      rows: [Row, Row];
      retiredHead: string;
      retiredCopies: [string, string];
      controlFragments: string[];
    };
    const source = pfefferbergRegistry.sources.find((s) =>
      s.servedLocationIds.includes(GLASPALAST),
    )!;
    const entry = source.entryUrls[0]!;
    const [past, other] = fixture.rows;
    const retired = `<html><head>${fixture.retiredHead}</head><body><main>${fixture.retiredCopies.map((html) => `<div class="event-detail">${html}</div>`).join('')}</main></body></html>`;
    const bodies = new Map([
      [entry, calendarHTML(entry, fixture.rows)],
      [other.url, detailHTML({ fragments: fixture.controlFragments.map((html) => ({ html })) })],
    ]);
    if (scenario !== 'missing')
      bodies.set(
        past.url,
        scenario === 'disagreeing'
          ? retired.replace('Gerade keine Termine', 'Termine folgen')
          : retired,
      );
    const calls: string[] = [];
    const outcome = await collectPfefferbergSource(
      { runId, scope: { kind: 'date-bounded', from: fixture.date, to: null } },
      source,
      {
        clock: () => fixture.captureTime,
        transport: {
          async get(url) {
            calls.push(url);
            const html = bodies.get(url);
            if (!html) throw new Error('Required past detail fetch failed');
            return response(url, html);
          },
        },
      },
    );
    expect(calls).toEqual([entry, past.url, other.url]);
    expect(outcome.observations).toMatchObject([
      {
        identity: { nativePerformanceId: 'eventdate:26743' },
        facts: { schedule: { show: { localDate: '2026-12-05', localTime: '16:30' } } },
      },
    ]);
    if (scenario === 'retired') {
      expect(outcome.status, JSON.stringify(outcome.diagnostics)).toBe('success');
      expect(outcome.scopeComplete).toBe(true);
      expect(outcome.diagnostics).toContainEqual(
        expect.objectContaining({
          code: 'past-selected-slot-retired',
          evidence: [expect.objectContaining({ url: past.url, captureHash: hash(retired) })],
        }),
      );
      expect(outcome.diagnostics.some((d) => d.code.startsWith('row-dropped-'))).toBe(false);
    } else if (scenario === 'missing') {
      expect(outcome.status).toBe('partial');
      expect(outcome.scopeComplete).toBe(false);
      expect(outcome.diagnostics.map((d) => d.code)).toContain('detail-closure-incomplete');
    } else {
      expect(outcome.status).toBe('success');
      expect(outcome.diagnostics.map((d) => d.code)).toContain('row-dropped-missing-date');
      expect(outcome.diagnostics.map((d) => d.code)).not.toContain('past-selected-slot-retired');
    }
  },
);
it.each([
  { detail: 'retired', afterStart: true },
  { detail: 'retired', afterStart: false },
  { detail: 'dated', afterStart: true },
  { detail: 'dated', afterStart: false },
  { detail: 'listing-only date', afterStart: true },
])(
  'uses detail time to exclude a started slot (detail: $detail, after start: $afterStart)',
  async ({ detail, afterStart }) => {
    const {
      date,
      rows: [, row],
      crossing,
      controlFragments,
    } = load('retired-glaspalast-2026-12-05.json') as {
      date: string;
      rows: [Row, Row];
      crossing: { runStartedAt: string; detailObservedAt: string; head: string; copies: string[] };
      controlFragments: string[];
    };
    const source = pfefferbergRegistry.sources.find((s) =>
      s.servedLocationIds.includes(GLASPALAST),
    )!;
    const entry = source.entryUrls[0]!;
    const retired = detail === 'retired';
    const html = retired
      ? `<html><head>${crossing.head}</head><body><main>${crossing.copies.map((copy) => `<div class="event-detail">${copy}</div>`).join('')}</main></body></html>`
      : detailHTML({
          fragments: controlFragments
            .filter((html) => detail === 'dated' || !html.startsWith('<p'))
            .map((html) => ({ html })),
        });
    let now = crossing.runStartedAt;
    const calls: string[] = [];
    const outcome = await collectPfefferbergSource(
      { runId, scope: { kind: 'date-bounded', from: date, to: null } },
      source,
      {
        clock: () => now,
        transport: {
          async get(url) {
            calls.push(url);
            if (url === entry) return response(url, calendarHTML(entry, [row]));
            if (afterStart) now = crossing.detailObservedAt;
            return response(url, html);
          },
        },
      },
    );
    expect(calls).toEqual([entry, row.url]);
    const exclude = afterStart && detail !== 'listing-only date';
    expect(outcome.observations.map((event) => event.identity.nativePerformanceId)).toEqual(
      retired || exclude ? [] : ['eventdate:26743'],
    );
    const dropped = retired && !afterStart;
    expect(outcome.status, JSON.stringify(outcome.diagnostics)).toBe(
      dropped ? 'partial' : 'success',
    );
    expect(outcome.scopeComplete).toBe(!dropped);
    expect(outcome.diagnostics.some((d) => d.code === 'past-selected-slot-retired')).toBe(exclude);
    expect(outcome.diagnostics.some((d) => d.code === 'row-dropped-missing-date')).toBe(dropped);
  },
);
describe('retired past selected-slot context — exact original field projection', () => {
  const now = '2026-11-15T18:15:36.984Z';
  it.each(retiredFixture.cases)(
    'recognizes $card.id only after its resolved Berlin start, without emitting event facts',
    (f) => {
      const source = pfefferbergRegistry.sources.find((s) => s.id === f.sourceId)!;
      expect(
        retiredSelectedSlot(document(Buffer.from(retiredHTML(f))), f.url, f.card, source, now),
      ).toBe(true);
      expect(
        retiredSelectedSlot(
          document(Buffer.from(retiredHTML(f))),
          f.url,
          f.card,
          source,
          '2026-11-15T14:00:00Z',
        ),
      ).toBe(false);
      const parser = createPfefferbergParser(source, runId, now, {
        kind: 'date-bounded',
        from: '2026-11-15',
        to: null,
      });
      const row = {
        id: `event-1-${f.card.productionId}-${f.card.id}`,
        productionId: f.card.productionId,
        occurrenceId: f.card.id,
        url: f.url,
        localDate: f.card.date!,
        localTime: f.card.time!,
        title: f.card.title,
        literalClassLabels: [],
      };
      parser.parse(response(source.entryUrls[0]!, calendarHTML(source.entryUrls[0]!, [row])));
      const result = parser.parse(response(f.url, retiredHTML(f)));
      expect(result.observations).toEqual([]);
      expect(parser.observations).toEqual([]);
      expect(parser.closure()).toBe(true);
      expect(result.emptyEvidence).toBe(true);
      expect(parser.diagnostics.map((d) => d.code)).toContain('past-selected-slot-retired');
    },
  );
  it.each([
    ['missing explicit retirement', (s: string) => s.replaceAll('Gerade keine Termine', '')],
    ['one disagreeing copy', (s: string) => s.replace('Gerade keine Termine', 'Termine folgen')],
    ['selected status', (s: string) => s.replace('<h4', '<h3>+++ Abgesagt +++</h3><h4')],
    [
      'competing raw timestamp',
      (s: string) =>
        s.replace(
          '</head>',
          '<script type="application/ld+json">{"startDate":"2026-11-16T16:00", "broken": "\n"}</script></head>',
        ),
    ],
  ])('keeps %s unresolved', (_name, mutate) => {
    const f = retiredFixture.cases[0]!,
      source = pfefferbergRegistry.sources[0]!;
    expect(
      retiredSelectedSlot(
        document(Buffer.from(mutate(retiredHTML(f)))),
        f.url,
        f.card,
        source,
        now,
      ),
    ).toBe(false);
  });
  it('keeps DST ambiguity and native query/title/canonical disagreement strict', () => {
    const f = retiredFixture.cases[0]!,
      source = pfefferbergRegistry.sources[0]!,
      doc = document(Buffer.from(retiredHTML(f)));
    expect(
      retiredSelectedSlot(
        doc,
        f.url,
        { ...f.card, date: '2026-10-25', time: '02:30' },
        source,
        now,
      ),
    ).toBe(false);
    expect(() =>
      retiredSelectedSlot(doc, f.url.replace('31244', '99999'), f.card, source, now),
    ).toThrow('detail-query-response-mismatch');
    expect(() =>
      retiredSelectedSlot(doc, f.url, { ...f.card, title: 'Another show' }, source, now),
    ).toThrow('listing-detail-title-mismatch');
    expect(() =>
      retiredSelectedSlot(
        document(Buffer.from(retiredHTML(f).replace('/tridiculous-abc/', '/other/'))),
        f.url,
        f.card,
        source,
        now,
      ),
    ).toThrow('unexpected-production-canonical');
  });
  it('does not treat a missing selected date as retirement before show time', () => {
    const f = retiredFixture.cases[0]!,
      source = pfefferbergRegistry.sources[0]!,
      parser = createPfefferbergParser(source, runId, '2026-11-15T14:00:00Z', {
        kind: 'date-bounded',
        from: '2026-11-15',
        to: null,
      });
    const row = {
      id: `event-1-${f.card.productionId}-${f.card.id}`,
      productionId: f.card.productionId,
      occurrenceId: f.card.id,
      url: f.url,
      localDate: f.card.date!,
      localTime: f.card.time!,
      title: f.card.title,
      literalClassLabels: [],
    };
    parser.parse(response(source.entryUrls[0]!, calendarHTML(source.entryUrls[0]!, [row])));
    const result = parser.parse(response(f.url, retiredHTML(f)));
    expect(result.emptyEvidence).toBe(false);
    expect(result.warnings).toContainEqual(
      expect.objectContaining({ code: 'row-dropped-missing-date' }),
    );
  });
  it.each([
    { kind: 'all-published' } as CollectionScope,
    { kind: 'date-bounded', from: '2026-11-14', to: null } as CollectionScope,
  ])('does not use retirement as a historical replay bypass: %j', (requested) => {
    const f = retiredFixture.cases[0]!,
      source = pfefferbergRegistry.sources[0]!,
      parser = createPfefferbergParser(source, runId, now, requested);
    const row = {
      id: `event-1-${f.card.productionId}-${f.card.id}`,
      productionId: f.card.productionId,
      occurrenceId: f.card.id,
      url: f.url,
      localDate: f.card.date!,
      localTime: f.card.time!,
      title: f.card.title,
      literalClassLabels: [],
    };
    parser.parse(response(source.entryUrls[0]!, calendarHTML(source.entryUrls[0]!, [row])));
    const result = parser.parse(response(f.url, retiredHTML(f)));
    expect(result.emptyEvidence).toBe(false);
    expect(result.warnings).toContainEqual(
      expect.objectContaining({ code: 'row-dropped-missing-date' }),
    );
  });
});
