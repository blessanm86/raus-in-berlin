import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import {
  RunIdSchema,
  SourceOccurrenceSchema,
  type CollectionScope,
  type EventSchedule,
  type SourceOutcome,
  resolveBerlinCivilTime,
} from '@raus-in-berlin/events';
import { reconcileIdentities } from '../src/events/identity.js';
import { canonical } from '../src/maintenance/venue-data.js';
import { buildVenueObservation } from '../src/maintenance/venue-row.js';
import {
  tempodromRegistry,
  PROGRAMME,
  SOURCE,
  LARGE,
  SMALL,
} from '../src/venues/tempodrom/definition.js';
import { document } from '../src/venues/tempodrom/html.js';
import { hash, parseDetail, structured, type Card } from '../src/venues/tempodrom/normalize.js';
import { berlinTime } from '../src/venues/tempodrom/time.js';
import {
  collectTempodromSource,
  createTempodromParser,
  tempodromAdapter,
} from '../src/venues/tempodrom/adapter.js';
import { type SourceResult } from '../src/sources/transport.js';
import { legacyDetailReplay } from './legacy-detail-replay.js';
const source = tempodromRegistry.sources[0]!,
  runId = RunIdSchema.parse('run:tempodrom-fixture'),
  stamp = '2026-10-30T07:47:25.412Z';
const manifest = JSON.parse(
  readFileSync(new URL('./fixtures/tempodrom/manifest.json', import.meta.url), 'utf8'),
) as {
  programme: { path: string; sha256: string };
  entries: { url: string; path: string; sha256: string }[];
};
const read = (path: string) => readFileSync(new URL('../../../' + path, import.meta.url), 'utf8');
const root = read(manifest.programme.path),
  baseGraph = new Map([
    [PROGRAMME, root],
    ...manifest.entries.map((e) => [e.url, read(e.path)] as const),
  ]);
legacyDetailReplay(
  new URL('./fixtures/tempodrom/detail-crawl-replay.json', import.meta.url),
  tempodromAdapter,
  () => new Map(baseGraph),
  (body) => body.replace(/<h1>[^<]+<\/h1>/, '<h1></h1>'),
);

const url = (part: string) => manifest.entries.find((e) => e.url.includes(part))!.url;
const result = (u: string, body: string): SourceResult => ({
  url: u,
  status: 200,
  contentType: 'text/html',
  body: Buffer.from(body),
  attempts: 1,
  capture: {
    sha256: hash(body),
    bodyPath: '/ignored/fixture',
    provenancePath: '/ignored/fixture-proof',
  },
});
function single(part: string, change?: (text: string) => string) {
  const p = createTempodromParser(source, runId, stamp);
  p.parse(result(PROGRAMME, root));
  const target = url(part),
    html = baseGraph.get(target)!;
  return p.parse(result(target, change ? change(html) : html)).observations;
}

it('reconciles generated row facts to exact saved Tempodrom IDs, schedules, labels and notices', async () => {
  const holiday = single('holiday_on_ice');
  const first = holiday.find((o) => o.facts.schedule.show?.localDate === '2027-02-26')!;
  const second = holiday.find((o) => o.facts.schedule.show?.localDate === '2027-02-27')!;
  expect(first.identity.occurrenceKey).toBe(
    'https://www.tempodrom.de/event/holiday_on_ice_2027-02-26_2027-03-14_00/|2027-02-26|16:00',
  );
  expect(second.eventUrl).toBe(first.eventUrl);
  const [available] = single('azeem_');
  expect(available?.facts.availability).toBe('available');
  // The old Jenke page is linked from the current detail, not the programme.
  const { outcome } = await collect();
  expect(outcome.status).toBe('success');
  const jenke = outcome.observations.find((o) => o.eventUrl === url('jenke_von_wilmsdorff_2026'));
  expect(first.id).toBe(
    'observation:tempodrom-b0ef071741421b52f76e0ea260cf4cc66cd7c48eba1744003894f4db123aaeb2',
  );
  expect(first.facts.sourceLabels).toHaveLength(8);
  expect(jenke?.id).toBe(
    'observation:tempodrom-fe1e65a6e5773347cbefabfcf447ea017f741f6b3022ce53c0e5ffdf018cbfb1',
  );
  expect(jenke?.facts).toMatchObject({
    kind: 'notice',
    lifecycle: 'rescheduled',
    notices: [
      {
        kind: 'reschedule',
        priorSchedule: {
          show: { instant: '2026-04-11T18:00:00.000Z' },
          doors: { instant: '2026-04-11T17:00:00.000Z' },
          end: null,
        },
        priorLocationIds: [SMALL],
        replacementOccurrenceId: null,
      },
    ],
  });
  const rowSchedule = ({ show, doors, end, rawDateText }: EventSchedule) => {
    const clock = (t: EventSchedule['show']) =>
      t && { date: t.localDate, time: t.localTime, rawTimeText: t.rawText };
    return { show: clock(show), doors: clock(doors), end: clock(end), rawDateText };
  };
  const legacy = [first, second, available!, jenke!];
  const incoming = legacy.map((o) => {
    const { kind, description, availability, lifecycle, sourceLabels, notices, schedule } = o.facts;
    expect(description).toBeTruthy();
    return SourceOccurrenceSchema.parse(
      buildVenueObservation(
        {
          locator: '#performance',
          title: o.facts.title,
          ...rowSchedule(schedule),
          room: o.facts.locationIds[0],
          eventUrl: o.eventUrl,
          occurrenceKey: o.identity.occurrenceKey,
          description,
          availability,
          kind,
          lifecycle,
          sourceLabels,
          notices: notices.map(({ kind, text, priorLocationIds, priorSchedule }) => ({
            kind,
            text,
            priorLocationIds,
            priorSchedule: priorSchedule && rowSchedule(priorSchedule),
          })),
        },
        {
          source,
          scope: { kind: 'all-published' },
          evidence: o.evidence[0]!,
          referenceTime: stamp,
          previous: new Map(),
          locations: tempodromRegistry.locations,
          index: 1,
          warnings: [],
          capturedEvidence: new Map(),
        },
        resolveBerlinCivilTime,
        hash,
        canonical,
      ),
    );
  });
  const { decisions, observations } = reconcileIdentities({
    catalog: {
      schemaVersion: 1,
      venues: tempodromRegistry.venues,
      locations: tempodromRegistry.locations,
      sourceOccurrences: legacy,
      occurrences: [],
      revisions: [],
    },
    incoming,
  });
  expect(decisions.map(({ observationId, kind }) => [observationId, kind])).toEqual(
    legacy.map(({ id }) => [id, 'existing']),
  );
  expect(observations).toHaveLength(legacy.length);
  // The public snapshot omits host-specific clock interpretation and capture evidence.
  const publishedSchedule = ({ show, doors, end, rawDateText }: EventSchedule) => {
    const clock = (t: EventSchedule['show']) => {
      if (!t) return null;
      const { interpretation: _interpretation, ...publicClock } = t;
      return publicClock;
    };
    return { show: clock(show), doors: clock(doors), end: clock(end), rawDateText };
  };
  const publishedFacts = ({ schedule, notices, ...rest }: (typeof legacy)[number]['facts']) => ({
    ...rest,
    schedule: publishedSchedule(schedule),
    notices: notices.map(({ evidence: _evidence, priorSchedule, ...notice }) => ({
      ...notice,
      priorSchedule: priorSchedule && publishedSchedule(priorSchedule),
    })),
  });
  for (const o of legacy) {
    expect(publishedFacts(observations.find(({ id }) => o.id === id)!.facts)).toEqual(
      publishedFacts(o.facts),
    );
  }
});

async function collect(
  options: {
    mutate?: (map: Map<string, string>) => void;
    scope?: CollectionScope;
    previous?: SourceOutcome;
    cap?: number;
    fail?: string;
    referenceTime?: string;
  } = {},
) {
  const graph = new Map(baseGraph),
    requested: string[] = [];
  options.mutate?.(graph);
  const outcome = await collectTempodromSource(
    { runId, scope: options.scope ?? { kind: 'all-published' } },
    source,
    {
      clock: () => stamp,
      ...(options.referenceTime ? { referenceTime: options.referenceTime } : {}),
      ...(options.previous ? { previousSources: new Map([[SOURCE, options.previous]]) } : {}),
      transport: {
        async get(u, _signal, budget) {
          requested.push(u);
          if (budget) budget.remainingRequests--;
          if (u === options.fail) throw Error('Controlled late fixture failure');
          const b = graph.get(u);
          if (b === undefined) throw Error('Controlled missing fixture');
          return result(u, b);
        },
      },
    },
    { maxRequests: options.cap ?? 200 },
  );
  return { outcome, requested };
}
const mutation = (part: string, from: string, to: string) => (m: Map<string, string>) => {
  const u = url(part);
  expect(m.get(u)).toContain(from);
  m.set(u, m.get(u)!.replace(from, to));
};
it.each([
  ['published chain', '18.04.2027', true],
  ['non-forward date', '23.03.2027', false],
  ['unmatched replacement', '19.04.2027', false],
])('checks the %s without moving the old Culcha Candela slot', async (_case, target, accepted) => {
  // Minimal DOM projection of the retained programme and selected details; URLs and dates below
  // are literal expectations from the official pages, not derived from this projection.
  const rows = JSON.parse(
    readFileSync(new URL('./fixtures/tempodrom/chained-reschedule.json', import.meta.url), 'utf8'),
  ) as {
    slug: string;
    name: string;
    subtitle: string;
    date: string;
    heading: string;
    room: string;
    show: string;
    doors: string;
    state: string;
    body: string;
  }[];
  const details = new Map<string, string>();
  const structuredRows = [];
  const cards = [];
  for (const row of rows) {
    const href = `https://www.tempodrom.de/event/${row.slug}/`;
    const moved = row.state === 'moved';
    const sold = row.state === 'sold';
    const structuredRow = {
      '@type': 'Event',
      url: href,
      name: row.name,
      description: row.subtitle,
      startDate: `${row.date}T${row.show}:00`,
      endDate: row.date,
      doorTime: `${row.date}T${row.doors}:00`,
      eventStatus: moved ? 'EventCancelled' : 'EventScheduled',
      location: {
        name: 'Tempodrom Berlin',
        address: {
          streetAddress: 'Möckernstr. 10',
          postalCode: '10963',
          addressLocality: 'Berlin',
          addressCountry: 'DE',
        },
      },
      ...(sold ? { offers: { availability: 'https://schema.org/SoldOut', url: href } } : {}),
    };
    structuredRows.push(structuredRow);
    cards.push(`<div class="event-item" data-href="${href}"
      data-day="${row.date.replaceAll('-', '')}" data-month="${row.date.slice(0, 7).replace('-', '')}">
      <a class="stretched-link" href="${href}"><h3>${row.name}</h3></a>
      <span class="event-info-times">Beginn: ${row.show} Uhr | Einlass: ${row.doors} Uhr</span>
      ${moved || sold ? `<span class="no-tickets ${row.state}">${moved ? 'Verschoben' : 'Ausverkauft'}</span>` : ''}
      </div>`);
    details.set(
      href,
      `<link rel="canonical" href="${href}">
      <script type="application/ld+json">${JSON.stringify(structuredRow)}</script>
      <div class="side-teaser-menu"><h1>${row.name}</h1><h2>${row.subtitle}</h2>
      <div class="date txt">${row.heading}</div><dl><dt>Einlass</dt><dd>${row.doors} Uhr</dd>
      <dt>Beginn</dt><dd>${row.show} Uhr</dd><dt>Ort</dt><dd>${row.room}</dd></dl></div>
      ${moved || sold ? `<a class="big-btn ${row.state}">${moved ? 'Termin verschoben' : 'Ausverkauft'}</a>` : ''}
      <div id="event-txt-1"><p>${moved ? row.body.replace('Neuer Termin ist der 18.04.2027.', `Neuer Termin ist der ${target}.`) : row.body}</p></div>`,
    );
  }
  details.set(
    PROGRAMME,
    `<link rel="canonical" href="${PROGRAMME}"><h1>Programm &amp; Tickets</h1>
    <script type="application/ld+json">${JSON.stringify(structuredRows)}</script>
    <div class="event-list-program">${cards.join('')}</div>`,
  );
  const outcome = await tempodromAdapter.collect(
    { runId, scope: { kind: 'all-published' } },
    {
      clock: () => stamp,
      transport: {
        async get(href, _signal, budget) {
          if (budget) budget.remainingRequests--;
          expect(details.has(href)).toBe(true);
          return result(href, details.get(href)!);
        },
      },
    },
  );
  const collected = outcome.sources[0]!;
  if (!accepted) {
    expect(outcome.disposition).toBe('quarantined');
    expect(collected.diagnostics.map((d) => d.code)).toContain(
      target === '23.03.2027'
        ? 'unsupported-reschedule-notice'
        : 'calendar-detail-closure-incomplete',
    );
    return;
  }
  expect(collected.diagnostics).toEqual([]);
  expect(outcome.disposition).toBe('accepted');
  expect(
    collected.observations.map((o) => [
      o.id,
      o.facts.schedule.show?.localDate,
      o.facts.schedule.show?.localTime,
      o.facts.lifecycle,
      o.facts.locationIds,
    ]),
  ).toEqual([
    [
      'observation:tempodrom-85a9a08cf27b2f01075489d638e86dfe681d0544436b7468e2335bf59df5bec3',
      '2026-12-04',
      '20:00',
      'scheduled',
      [SMALL],
    ],
    [
      'observation:tempodrom-2dfe2ed1f959aa926f412ca917ad2f3b4fc2d6d449f7f650d20c04ed68571b14',
      '2027-03-23',
      '19:30',
      'rescheduled',
      [LARGE],
    ],
    [
      'observation:tempodrom-4d94dff12bc034b7c161b2776aabeab981e71a2f05d1f16ffdfdb33918b5015f',
      '2027-04-18',
      '19:30',
      'scheduled',
      [LARGE],
    ],
  ]);
  expect(collected.observations[1]!.facts).toMatchObject({
    kind: 'notice',
    notices: [
      {
        kind: 'reschedule',
        text: expect.stringContaining('Neuer Termin ist der 18.04.2027.'),
        priorSchedule: { show: { localDate: '2027-03-23' } },
        replacementOccurrenceId: null,
      },
    ],
  });
});
describe('Tempodrom source-derived positive fields', () => {
  it('binds all29 DOM projections to retained manifest hashes', () => {
    expect(hash(root)).toBe(manifest.programme.sha256);
    expect(manifest.entries).toHaveLength(29);
    for (const e of manifest.entries) expect(hash(read(e.path))).toBe(e.sha256);
  });
  it.each([
    ['dabeull_', '20:00', '19:00', LARGE],
    ['abishek_', '19:30', '18:30', SMALL],
    ['azeem_', '21:45', '21:15', SMALL],
    ['danger_dan_2026-11-06', '20:30', '19:00', LARGE],
  ])(
    'uses labelled actual %s clocks and room, not rounded URL hours',
    (part, show, doors, room) => {
      const o = single(part!)[0]!;
      expect(o.facts.schedule.show?.localTime).toBe(show);
      expect(o.facts.schedule.doors?.localTime).toBe(doors);
      expect(o.facts.locationIds).toEqual([room]);
      expect(o.identity.keyStrength).toBe('occurrence_url');
      expect(o.identity.nativePerformanceId).toBeNull();
      expect(o.facts.schedule.end).toBeNull();
      expect(SourceOccurrenceSchema.safeParse(o).success).toBe(true);
    },
  );
  it('retains actual source timing labels', () => {
    const o = single('dabeull_')[0]!;
    expect(o.facts.schedule.show?.rawText).toBe('Beginn 20:00 Uhr');
    expect(o.facts.schedule.doors?.rawText).toBe('Einlass 19:00 Uhr');
  });
  it.each([
    ['hermanos_', 'Die Augen des Kondors Tour Support: Gaby Moreno'],
    ['sarah_brightman', 'A Winter Symphony Support: Tonči Huljić'],
  ])(
    'preserves actual %s support label with bounded structured corroboration',
    (part, subtitle) => {
      expect(single(part!)[0]!.facts.sourceLabels).toContainEqual({
        field: 'subtitle',
        value: subtitle,
      });
    },
  );
  it('retains decoded entity presentation and literal punctuation', () => {
    expect(single('scala_und')[0]!.facts.title).toBe('Scala & Kolacny Brothers');
    expect(single('nights_on')[0]!.facts.title).toContain("'27");
  });
  it('keeps the old Elvis occurrence a dated reschedule notice, separately from the new scheduled ID', () => {
    const old = single('the_elvis_story_2026')[0]!,
      next = single('the_elvis_story_2027')[0]!;
    expect(old.facts).toMatchObject({ kind: 'notice', lifecycle: 'rescheduled' });
    expect(old.facts.schedule.show?.localDate).toBe('2026-11-17');
    expect(old.facts.notices[0]).toMatchObject({
      kind: 'reschedule',
      priorSchedule: { show: { localDate: '2026-11-17' } },
      replacementOccurrenceId: null,
    });
    expect(next.facts).toMatchObject({ kind: 'performance', lifecycle: 'scheduled' });
    expect(next.facts.schedule.show?.localDate).toBe('2027-05-31');
    expect(old.id).not.toBe(next.id);
    expect(old.identity.occurrenceKey).not.toBe(next.identity.occurrenceKey);
  });
  it.each(['bonnie_tyler', 'lover-a_tribute'])(
    'uses actual %s cancellation control and machine corroboration',
    (part) => {
      const o = single(part)[0]!;
      expect(o.facts.lifecycle).toBe('cancelled');
      expect(o.facts.notices[0]!.kind).toBe('cancellation');
    },
  );
  it.each(['moritz_hohl', 'ariana_baborie', 'jerry_vsan_2027-03-18'])(
    'keeps %s sold-out independent of scheduled lifecycle',
    (part) =>
      expect(single(part)[0]!.facts).toMatchObject({
        availability: 'sold_out',
        lifecycle: 'scheduled',
      }),
  );
  it('does not transfer biography sold-out history or neighboring dates to current availability', () => {
    expect(single('azeem_')[0]!.facts.availability).toBe('available');
    expect(single('jerry_vsan_2027-03-17')[0]!.facts.availability).toBe('available');
  });
  it.each([
    ['abishek_', 'https://cornershopgroup.com/event/abishek-kumar-2026'],
    ['azeem_', 'https://cornershopgroup.com/event/azeem%202026%20tour%202'],
    ['berlin_salsacongress', 'https://berlinsalsacongress.co/'],
  ])('retains explicitly labelled body ticket links for %s without fetching shops', (part, link) =>
    expect(single(part!)[0]!.ticketUrls).toContain(link),
  );
  it('retains current presale event with unknown availability and no invented ticket purchase link', () => {
    const o = single('ashe_')[0]!;
    expect(o.facts.availability).toBe('unknown');
    expect(o.ticketUrls).toEqual([]);
    expect(o.facts.sourceLabels).toContainEqual({
      field: 'presale_notice',
      value: 'Bald im VVK Email-Erinnerung erhalten',
    });
  });
  it.each(['milano_', 'lune_', 'jenke_'])(
    'retains %s current replacement and literal history without inventing old occurrence',
    (part) => {
      const o = single(part)[0]!;
      expect(o.facts.lifecycle).toBe('scheduled');
      expect(o.facts.kind).toBe('performance');
      expect(o.facts.notices.some((n) => n.kind === 'other')).toBe(true);
      expect(
        o.facts.notices.every(
          (n) => n.priorSchedule === null && n.replacementOccurrenceId === null,
        ),
      ).toBe(true);
    },
  );
  it.each([
    ['roncalli_weihnachts', 35],
    ['holiday_on_ice', 25],
  ])('expands only actual %s table shows with one-hour-relative doors', (part, count) => {
    const rows = single(String(part));
    expect(rows).toHaveLength(Number(count));
    expect(new Set(rows.map((o) => o.identity.occurrenceKey)).size).toBe(Number(count));
    for (const o of rows) {
      expect(o.identity.keyStrength).toBe('fallback');
      expect(o.identity.productionId).toBe(o.eventUrl);
      expect(o.facts.schedule.show?.localTime).not.toBeNull();
      expect(o.facts.schedule.doors?.localTime).not.toBeNull();
      expect(o.facts.schedule.end).toBeNull();
    }
    if (String(part).startsWith('roncalli')) {
      expect(rows.some((o) => o.facts.schedule.show?.localDate === '2026-12-31')).toBe(false);
      expect(
        rows.find((o) => o.facts.schedule.show?.localDate === '2027-01-01')!.facts.schedule.show
          ?.localTime,
      ).toBe('13:00');
    }
  });
  it('keeps separately published DSO identity distinct from circus child slots', () => {
    const dso = single('roncalli_und')[0]!,
      circus = single('roncalli_weihnachts');
    expect(circus.every((c) => c.id !== dso.id && c.eventUrl !== dso.eventUrl)).toBe(true);
  });
  it('uses two explicit Marillion dates without inventing clocks and retains actual unsplit ranges', () => {
    const m = single('marillion_');
    expect(m.map((o) => o.facts.schedule.show?.localDate)).toEqual(['2027-07-02', '2027-07-03']);
    for (const o of m)
      expect(o.facts.schedule).toMatchObject({
        show: { localTime: null, instant: null, resolution: 'date_only' },
        doors: null,
        end: null,
      });
    for (const [part, end] of [
      ['snooker_', '2027-01-31'],
      ['berlin_salsacongress', '2027-08-29'],
    ]) {
      const r = single(part!);
      expect(r).toHaveLength(1);
      expect(r[0]!.facts.schedule).toMatchObject({
        show: { localTime: null },
        doors: null,
        end: { localDate: end, localTime: null, instant: null, resolution: 'date_only' },
      });
    }
  });
});
describe('Tempodrom controlled layout/field and source failure boundaries', () => {
  it.each([
    ['visible date mismatch', 'dabeull_', 'Dienstag, 03. Nov. 2026', 'Dienstag, 10. Nov. 2026'],
    ['wrong weekday', 'dabeull_', 'Dienstag, 03. Nov. 2026', 'Mittwoch, 03. Nov. 2026'],
    ['missing description', 'dabeull_', 'id="event-txt-1"', 'id="changed"'],
    ['building conflict', 'dabeull_', 'Tempodrom Berlin', 'Offsite venue'],
    ['machine show mismatch', 'dabeull_', '2026-11-03T20:00:00', '2026-11-03T21:00:00'],
    ['labelled show mismatch', 'dabeull_', '20:00 Uhr', '21:00 Uhr'],
    [
      'unsupported change',
      'dabeull_',
      'Dabeull Live Band in Berlin',
      'Das Konzert wird ins Lido verlegt.',
    ],
    ['historical target mismatch', 'milano_', '20.11.2026 verschoben', '21.11.2026 verschoben'],
    ['support mismatch', 'hermanos_', 'Support:', 'Special guest:'],
    ['missing required table', 'holiday_on_ice', '<table', '<aside'],
    [
      'malformed table time',
      'holiday_on_ice',
      '16:00 Uhr + 19:30 Uhr',
      '16:00 Uhr + VIP 19:30 Uhr',
    ],
    [
      'unqualified relative doors',
      'holiday_on_ice',
      'Der Einlass ist jeweils 1 Stunde vorher.',
      'Der Einlass ist meistens 1 Stunde vorher.',
    ],
    [
      'unknown Marillion programmes',
      'marillion_',
      '2 verschiedene Programme.',
      'Verschiedene Programme.',
    ],
  ])('rejects %s without source invention', (_name, part, from, to) => {
    expect(() => single(part!, (s) => s.replace(from!, to!))).toThrow();
  });
  it('rejects a newly explicit untabled range session clock', () =>
    expect(() =>
      single('snooker_', (s) =>
        s.replace(
          'German Masters 2027 – Die Snooker-Elite kehrt nach Berlin zurück',
          'Spielzeiten: 19:00 Uhr',
        ),
      ),
    ).toThrow('new-range-performance-schedule'));
  it('preserves a new untimed range with the reviewed date-only grammar and no session claims', () => {
    const text = baseGraph.get(url('snooker_'))!.replaceAll('Snooker', 'New multi-day event');
    const rootData = structured(document(Buffer.from(root))).find(
      (e) => e.url === url('snooker_'),
    )!;
    const ev = {
      sourceId: SOURCE,
      runId,
      url: rootData.url,
      captureHash: hash(text),
      locator: 'controlled',
      excerpt: null,
    };
    const claim = parseDetail(
      document(Buffer.from(text)),
      { event: { ...rootData, name: 'New multi-day event' }, raw: '', flags: [], evidence: ev },
      ev,
      stamp,
    );
    expect(claim.observations).toHaveLength(1);
    expect(claim.observations[0]!.facts.schedule).toMatchObject({
      show: { localTime: null },
      doors: null,
      end: { localDate: '2027-01-31', localTime: null },
    });
  });
  it('rejects duplicate literal table slots', () => {
    expect(() =>
      single('roncalli_weihnachts', (s) => s.replace('15:00 + 20:00 Uhr', '15:00 + 15:00 Uhr')),
    ).toThrow('duplicate-or-empty-performance-slots');
  });
  it('preserves DST uncertainty and never guesses a midnight clock', () => {
    expect(berlinTime('2027-03-28', '02:30', 'controlled gap')).toMatchObject({
      resolution: 'nonexistent',
      instant: null,
      offset: null,
    });
    expect(berlinTime('2027-10-31', '02:30', 'controlled overlap')).toMatchObject({
      resolution: 'ambiguous',
      instant: null,
      offset: null,
    });
    expect(berlinTime('2027-07-02', null, 'source date')).toMatchObject({
      resolution: 'date_only',
      localTime: null,
      instant: null,
    });
  });
  it('requires complete source-derived subset root/detail closure with stable two-parser facts', async () => {
    const a = await collect(),
      b = await collect();
    expect(a.outcome.status).toBe('success');
    expect(a.requested).toHaveLength(30);
    expect(a.outcome.observations).toHaveLength(88);
    expect(a.outcome.observations.map((o) => [o.id, o.identity, o.payloadHash])).toEqual(
      b.outcome.observations.map((o) => [o.id, o.identity, o.payloadHash]),
    );
  });
  it('retains an unknown programme badge on the corroborated detail schedule', async () => {
    const badge = readFileSync(
      new URL('./fixtures/tempodrom/unknown-badge.html', import.meta.url),
      'utf8',
    );
    const target = url('the_elvis_story_2027');
    const { outcome } = await collect({
      mutate: (g) => {
        const programme = g.get(PROGRAMME)!;
        const card = programme.indexOf(`data-href="${new URL(target).pathname}"`);
        expect(card).toBeGreaterThan(-1);
        const closingTitle = programme.indexOf('</h3>', card) + '</h3>'.length;
        g.set(PROGRAMME, programme.slice(0, closingTitle) + badge + programme.slice(closingTitle));
      },
    });
    expect(outcome.status).toBe('success');
    expect(outcome.observations.find((o) => o.eventUrl === target)?.facts).toMatchObject({
      lifecycle: 'unknown',
      availability: 'unknown',
      schedule: { show: { localDate: '2027-05-31', localTime: '20:00' } },
      notices: expect.arrayContaining([
        expect.objectContaining({ kind: 'other', text: 'Abendkasse in Vorbereitung' }),
      ]),
    });
    expect(outcome.diagnostics).toContainEqual(
      expect.objectContaining({
        code: 'unrecognized-status-notice',
        evidence: [
          expect.objectContaining({ url: PROGRAMME, locator: expect.stringContaining(target) }),
        ],
      }),
    );
  });
  it.each([
    ['shell', (m: Map<string, string>) => m.set(PROGRAMME, '<h1>Changed page</h1>')],
    [
      'new pagination',
      (m: Map<string, string>) =>
        m.set(PROGRAMME, m.get(PROGRAMME)! + '<a rel="next" href="?page=2">MORE</a>'),
    ],
    [
      'new card',
      (m: Map<string, string>) =>
        m.set(
          PROGRAMME,
          m
            .get(PROGRAMME)!
            .replace('event-item b-margin', 'event-item b-margin unexpected')
            .replace('data-day="20261030"', 'data-day="20261031"'),
        ),
    ],
    [
      'missing replacement',
      (m: Map<string, string>) =>
        m.set(
          url('the_elvis_story_2027'),
          m
            .get(url('the_elvis_story_2027'))!
            .replace('Ersatztermin vom 17.11.2026', 'Ordinary show'),
        ),
    ],
  ])('does not accept %s as complete coverage', async (_name, mutate) => {
    const r = await collect({ mutate });
    expect(r.outcome.scopeComplete).toBe(false);
    expect(r.outcome.status).not.toBe('success');
  });
  it.each([
    ['jenke_von_wilmsdorff_2026', '2026-04-11', '20:00', SMALL],
    ['lune_2026', '2026-04-23', '19:30', LARGE],
  ])('retains independently published %s old history fields', async (part, date, clock, room) => {
    const { outcome } = await collect();
    const old = outcome.observations.find((o) => o.eventUrl === url(part!))!;
    expect(old.facts).toMatchObject({
      kind: 'notice',
      lifecycle: 'rescheduled',
      locationIds: [room],
      schedule: { show: { localDate: date, localTime: clock } },
    });
    expect(old.evidence.some((e) => e.locator === 'published-parent-history-link')).toBe(true);
    expect(
      old.facts.notices.some(
        (n) => n.kind === 'reschedule' && n.priorSchedule?.show?.localDate === date,
      ),
    ).toBe(true);
  });
  it('requires the old page reciprocal current backlink', async () => {
    const target = url('lune_2026');
    const r = await collect({
      mutate: (m) =>
        m.set(
          target,
          m
            .get(target)!
            .replaceAll(
              'href="https://www.tempodrom.de/event/lune_2027-04-15_19/"',
              'href="#removed"',
            ),
        ),
    });
    expect(r.outcome.status).not.toBe('success');
    expect(r.outcome.scopeComplete).toBe(false);
  });
  it('normalizes relative historical links without changing facts or identities', async () => {
    const a = await collect(),
      b = await collect({
        mutate: (m) => {
          for (const [u, h] of m)
            m.set(u, h.replaceAll('href="https://www.tempodrom.de/event/', 'href="/event/'));
        },
      });
    expect(b.outcome.status).toBe('success');
    expect(b.outcome.observations.map((o) => [o.id, o.identity, o.payloadHash])).toEqual(
      a.outcome.observations.map((o) => [o.id, o.identity, o.payloadHash]),
    );
  });
  it('quarantines a late required detail failure while retaining earlier candidates', async () => {
    const r = await collect({ fail: manifest.entries.at(-1)!.url });
    expect(r.outcome.scopeComplete).toBe(false);
    expect(r.outcome.observations.length).toBeGreaterThan(0);
    expect(r.outcome.diagnostics.some((d) => d.code === 'required-detail-failed')).toBe(true);
  });
  it('does not accept a request cap as absence or complete termination', async () => {
    const r = await collect({ cap: 3 });
    expect(r.outcome.scopeComplete).toBe(false);
    expect(r.outcome.partitions[0]!.termination).toBe('request-cap');
  });
  it('retains a continuous event on dates inside the range without expanding daily rows', async () => {
    const range = JSON.parse(
      readFileSync(new URL('./fixtures/tempodrom/continuous-range.json', import.meta.url), 'utf8'),
    ) as { detail: string; start: string; within: string; end: string };
    const scope: CollectionScope = { kind: 'date-bounded', from: range.within, to: range.within };
    const a = await collect({ scope });
    expect(a.outcome.status).toBe('success');
    expect(a.outcome.observations).toHaveLength(1);
    expect(a.outcome.observations[0]!.facts.schedule).toMatchObject({
      show: { localDate: range.start, localTime: null },
      end: { localDate: range.end, localTime: null },
    });
    expect(a.requested).toEqual([PROGRAMME, url(range.detail)]);
    expect((await collect({ scope, previous: a.outcome })).outcome.status).toBe('success');
    const during = await collect({ scope, referenceTime: '2027-01-27T23:15:00.000Z' });
    expect(during.outcome.status).toBe('success');
    expect(during.outcome.observations).toHaveLength(1);
    expect(during.outcome.observations[0]).toMatchObject({
      id: a.outcome.observations[0]!.id,
      facts: { schedule: { show: { localDate: range.within }, end: { localDate: range.end } } },
    });
    const after = await collect({ scope: { kind: 'date-bounded', from: '2027-02-01', to: null } });
    expect(after.outcome.observations.some((o) => o.eventUrl === url(range.detail))).toBe(false);
  });
  it('closes a verified untitled single performance without losing other programme rows', async () => {
    const fixture = JSON.parse(
      readFileSync(
        new URL('./fixtures/tempodrom/untitled-performance.json', import.meta.url),
        'utf8',
      ),
    ) as { slug: string; title: string; controlSlug: string };
    const eventURL = url(fixture.slug);
    const control = await collect();
    expect(control.outcome.status).toBe('success');
    expect(control.outcome.observations.some((o) => o.eventUrl === eventURL)).toBe(true);
    const { outcome, requested } = await collect({
      mutate(graph) {
        for (const [href, tag] of [
          [PROGRAMME, 'h3'],
          [eventURL, 'h1'],
        ] as const) {
          graph.set(
            href,
            graph
              .get(href)!
              .replace(`<${tag}>${fixture.title}</${tag}>`, `<${tag}></${tag}>`)
              .replace(new RegExp(`("name":\\s*)"${fixture.title}"`), '$1""'),
          );
        }
      },
    });
    expect(requested).toContain(eventURL);
    expect(outcome.status).toBe('success');
    expect(outcome.observations.some((o) => o.eventUrl === url(fixture.controlSlug))).toBe(true);
    expect(outcome.observations.map((o) => o.id).sort()).toEqual(
      control.outcome.observations
        .filter((o) => o.eventUrl !== eventURL)
        .map((o) => o.id)
        .sort(),
    );
    expect(outcome.diagnostics.filter((d) => d.code === 'row-dropped-missing-title')).toEqual([
      expect.objectContaining({
        evidence: [expect.objectContaining({ url: eventURL, locator: 'row:1' })],
      }),
    ]);
  });
  it.each([true, false])(
    'keeps the other programme rows with detail-date evidence=%s',
    async (hasDate) => {
      const { slug, date, clock, detailDate, controlSlug } = JSON.parse(
        readFileSync(
          new URL('./fixtures/tempodrom/untitled-performance.json', import.meta.url),
          'utf8',
        ),
      ) as { slug: string; date: string; clock: string; detailDate: string; controlSlug: string };
      const eventURL = url(slug);
      const graph = new Map(baseGraph);
      for (const href of [PROGRAMME, eventURL]) {
        let html = graph
          .get(href)!
          .replace(
            new RegExp(`("startDate":\\s*)"${date}T${clock}:00",\\s*"endDate":\\s*"${date}"`),
            '$1"","endDate":""',
          );
        if (href === PROGRAMME)
          html = html.replace(
            /(data-href="[^"\n]*azeem_banatwalla[^"\n]*") data-month="202610" data-day="20261030"/,
            '$1',
          );
        else if (!hasDate)
          html = html.replace(
            `${detailDate} <span class="atc-tempodrom">`,
            '<span class="atc-tempodrom">',
          );
        expect(html).not.toBe(graph.get(href));
        graph.set(href, html);
      }
      const collected = await tempodromAdapter.collect(
        { runId, scope: { kind: 'all-published' } },
        {
          clock: () => stamp,
          transport: {
            async get(href, _signal, budget) {
              if (budget) budget.remainingRequests--;
              return result(href, graph.get(href)!);
            },
          },
        },
      );
      expect(collected.disposition).toBe('accepted');
      const source = collected.sources[0]!;
      expect(
        source.observations.find((o) => o.eventUrl === url(controlSlug))?.facts.schedule.show
          ?.localTime,
      ).toBe('19:30');
      const target = source.observations.find((o) => o.eventUrl === eventURL);
      if (hasDate) {
        expect(target?.facts).toMatchObject({
          lifecycle: 'scheduled',
          schedule: { show: { localDate: date, localTime: null }, doors: null, end: null },
        });
        expect(source.diagnostics.map((d) => d.code)).toContain('unusable-show-time');
      } else {
        expect(target).toBeUndefined();
        expect(source.diagnostics.filter((d) => d.code === 'row-dropped-missing-date')).toEqual([
          expect.objectContaining({
            evidence: [expect.objectContaining({ url: eventURL, locator: 'row:1' })],
          }),
        ]);
      }
    },
  );
  it('warns without blocking on availability loss for bounded repetitions', async () => {
    const scope: CollectionScope = { kind: 'date-bounded', from: '2027-04-19', to: '2027-04-19' },
      a = (await collect({ scope })).outcome;
    expect(a.status).toBe('success');
    const old = structuredClone(a);
    old.observations[0]!.facts.availability = 'available';
    const b = await collect({ scope, previous: old });
    expect(b.outcome.scopeComplete).toBe(true);
    expect(b.outcome.diagnostics.some((d) => d.code === 'optional-field-loss')).toBe(true);
  });
});

const unknownTimes = JSON.parse(
  readFileSync(new URL('./fixtures/tempodrom-audit/unknown-times.json', import.meta.url), 'utf8'),
) as { url: string; programme: string; detail: string };
describe('Tempodrom observed tbd clocks', () => {
  function parse(programme = unknownTimes.programme, detail = unknownTimes.detail) {
    const p = createTempodromParser(source, runId, stamp);
    p.parse(result(PROGRAMME, programme));
    return p.parse(result(unknownTimes.url, detail)).observations[0]!;
  }
  it('keeps the explicit date and canonical identity without inventing midnight or doors', () => {
    const o = parse();
    expect(o.facts.schedule).toMatchObject({
      show: { localDate: '2027-06-23', localTime: null, instant: null, resolution: 'date_only' },
      doors: null,
      end: null,
    });
    expect(o.identity.occurrenceKey).toBe(unknownTimes.url);
    expect(o.facts.locationIds).toEqual([LARGE]);
  });
  it.each(['Beginn: tbd | Einlass: 19:00 Uhr', 'Beginn: unbekannt | Einlass: tbd'])(
    'rejects unmatched listing placeholder %s',
    (label) => {
      expect(() =>
        parse(unknownTimes.programme.replace('Beginn: <i>tbd</i> | Einlass: <i>tbd</i>', label)),
      ).toThrow();
    },
  );
  it('does not silently interpret a concrete midnight clock as unknown', () => {
    expect(() =>
      parse(
        unknownTimes.programme.replace(
          'Beginn: <i>tbd</i> | Einlass: <i>tbd</i>',
          'Beginn: 00:00 Uhr | Einlass: 23:00 Uhr',
        ),
      ),
    ).toThrow();
  });
  it('rejects a detail placeholder conflict', () => {
    expect(() =>
      parse(
        unknownTimes.programme,
        unknownTimes.detail.replace('<dd><i>tbd</i></dd>', '<dd>19:00 Uhr</dd>'),
      ),
    ).toThrow();
  });
});

it('proves an empty future scope from the nonempty complete listing without fetching old details', async () => {
  const r = await collect({ scope: { kind: 'date-bounded', from: '2030-01-01', to: null } });
  expect(r.outcome.status).toBe('success');
  expect(r.outcome.observations).toEqual([]);
  expect(r.requested).toEqual([PROGRAMME]);
  expect(r.outcome.partitions[0]!.emptyEvidence.length).toBeGreaterThan(0);
});
it('fetches a production starting before the bounds to discover only explicitly published child starts', async () => {
  const r = await collect({
    scope: { kind: 'date-bounded', from: '2027-02-28', to: '2027-02-28' },
  });
  expect(r.outcome.status).toBe('success');
  expect(r.requested).toContain(url('holiday_on_ice'));
  expect(r.outcome.observations.length).toBeGreaterThan(0);
  expect(
    r.outcome.observations.every((o) => o.facts.schedule.show?.localDate === '2027-02-28'),
  ).toBe(true);
});
