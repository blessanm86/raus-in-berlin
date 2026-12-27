import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import {
  RunIdSchema,
  SourceOccurrenceSchema,
  type CollectionScope,
  type SourceOccurrence,
  type SourceOutcome,
  resolveBerlinCivilTime,
} from '@raus-in-berlin/events';
import { replayCases } from '../acceptance/venue-acceptance.js';
import { reconcileIdentities } from '../src/events/identity.js';
import { generatedProviders } from '../src/generated-venues/index.js';
import { canonical, digest as hash } from '../src/maintenance/venue-data.js';
import { type SourceResult } from '../src/sources/transport.js';
import { legacyDetailReplay } from './legacy-detail-replay.js';

const available = process.env.GITHUB_ACTIONS || existsSync('/var/run/docker.sock');
const installed = await generatedProviders
  .find(({ slug, active }) => slug === 'tempodrom' && active)!
  .load();
const { adapter: tempodromAdapter, registry: tempodromRegistry } = installed;
const PROGRAMME = 'https://www.tempodrom.de/programm-und-tickets/';
const SOURCE = 'source:tempodrom-programme';
const LARGE = 'location:tempodrom-grosse-arena';
const SMALL = 'location:tempodrom-kleine-arena';
const runId = RunIdSchema.parse('run:tempodrom-fixture');
const stamp = '2026-10-30T07:47:25.412Z';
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
if (available)
  legacyDetailReplay(
    new URL('./fixtures/tempodrom/detail-crawl-replay.json', import.meta.url),
    tempodromAdapter,
    () => new Map(baseGraph),
    (body) => body.replace(/<h1>[^<]+<\/h1>/, '<h1></h1>'),
  );

it.skipIf(!available)(
  'assigns starred starts to independently required orchestra details',
  async () => {
    const cases: unknown = JSON.parse(
      readFileSync(
        new URL('./fixtures/tempodrom/nested-performance-replay.json', import.meta.url),
        'utf8',
      ),
    );
    await replayCases(installed, cases);
  },
  180_000,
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
let baseline: ReturnType<typeof collect>;
async function single(part: string) {
  const { outcome } = await (baseline ??= collect());
  expect(outcome.status).toBe('success');
  const eventUrl = url(part);
  const [first, ...rest] = outcome.observations.filter((row) => row.eventUrl === eventUrl);
  assert(first, `Expected an observation for ${eventUrl}`);
  return [first, ...rest] as const;
}

it.skipIf(!available)('reconciles installed Tempodrom rows to saved legacy IDs', async () => {
  const holiday = await single('holiday_on_ice');
  const first = holiday.find((o) => o.facts.schedule.show?.localDate === '2027-02-26')!;
  const second = holiday.find((o) => o.facts.schedule.show?.localDate === '2027-02-27')!;
  expect(first.identity.occurrenceKey).toBe(
    'https://www.tempodrom.de/event/holiday_on_ice_2027-02-26_2027-03-14_00/|2027-02-26|16:00',
  );
  expect(second.eventUrl).toBe(first.eventUrl);
  const [azeem] = await single('azeem_');
  expect(azeem?.facts.availability).toBe('available');
  // The old Jenke page is linked from the current detail, not the programme.
  const { outcome } = await collect();
  expect(outcome.status).toBe('success');
  const jenke = outcome.observations.find((o) => o.eventUrl === url('jenke_von_wilmsdorff_2026'));
  expect(first.facts.sourceLabels).toHaveLength(8);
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
  const incoming = [first, second, azeem!, jenke!];
  // Keys and IDs were frozen from the incumbent independently of the installed output.
  const seed = [
    [
      'holiday_on_ice_2027-02-26_2027-03-14_00/|2027-02-26|16:00',
      'b0ef071741421b52f76e0ea260cf4cc66cd7c48eba1744003894f4db123aaeb2',
    ],
    [
      'holiday_on_ice_2027-02-26_2027-03-14_00/|2027-02-27|13:00',
      '72ee8e5de5dbf148444cf9148d1791926f05440ee70031b106ff02b5696e2157',
    ],
    [
      'azeem_banatwalla_2026-10-30_21/',
      '3a5b45991e4302b6f3b65b3abdc7d07bd985a10033db33236db821108448986e',
    ],
    [
      'jenke_von_wilmsdorff_2026-04-11_20/',
      'fe1e65a6e5773347cbefabfcf447ea017f741f6b3022ce53c0e5ffdf018cbfb1',
    ],
  ];
  const legacy = seed.map(([key, hash], index) => {
    const o = incoming[index]!;
    expect(o.facts.description).toBeTruthy();
    return SourceOccurrenceSchema.parse({
      ...o,
      id: `observation:tempodrom-${hash}`,
      identity: { ...o.identity, occurrenceKey: `https://www.tempodrom.de/event/${key}` },
    });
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
});

async function collect(
  options: {
    mutate?: (map: Map<string, string>) => void;
    scope?: CollectionScope;
    previous?: SourceOutcome;
    fail?: string;
    referenceTime?: string;
  } = {},
) {
  const graph = new Map(baseGraph),
    requested: string[] = [];
  options.mutate?.(graph);
  const provider = await tempodromAdapter.collect(
    { runId, scope: options.scope ?? { kind: 'all-published' } },
    {
      clock: () => options.referenceTime ?? stamp,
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
  );
  return { outcome: provider.sources[0]!, provider, requested };
}
const mutation = (part: string, from: string, to: string) => (m: Map<string, string>) => {
  const u = url(part);
  expect(m.get(u)).toContain(from);
  m.set(u, m.get(u)!.replace(from, to));
};
it.skipIf(!available).each([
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
      o.identity.occurrenceKey,
      o.facts.schedule.show?.localDate,
      o.facts.schedule.show?.localTime,
      o.facts.lifecycle,
      o.facts.locationIds,
    ]),
  ).toEqual([
    [
      'https://www.tempodrom.de/event/ariana_baborie_2026-12-04_20/',
      '2026-12-04',
      '20:00',
      'scheduled',
      [SMALL],
    ],
    [
      'https://www.tempodrom.de/event/culcha_candela_2027-03-23_19/',
      '2027-03-23',
      '19:30',
      'rescheduled',
      [LARGE],
    ],
    [
      'https://www.tempodrom.de/event/culcha_candela_2027-04-18_19/',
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
describe.skipIf(!available)('Tempodrom source-derived positive fields', () => {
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
    async (part, show, doors, room) => {
      const [o] = await single(part!);
      expect(o.facts.schedule.show?.localTime).toBe(show);
      expect(o.facts.schedule.doors?.localTime).toBe(doors);
      expect(o.facts.locationIds).toEqual([room]);
      expect(o.identity.keyStrength).toBe('occurrence_url');
      expect(o.identity.nativePerformanceId).toBeNull();
      expect(o.facts.schedule.end).toBeNull();
      expect(SourceOccurrenceSchema.safeParse(o).success).toBe(true);
    },
  );
  it('retains actual source timing labels', async () => {
    const [o] = await single('dabeull_');
    expect(o.facts.schedule.show?.rawText).toBe('Beginn 20:00 Uhr');
    expect(o.facts.schedule.doors?.rawText).toBe('Einlass 19:00 Uhr');
  });
  it.each([
    ['hermanos_', 'Die Augen des Kondors Tour Support: Gaby Moreno'],
    ['sarah_brightman', 'A Winter Symphony Support: Tonči Huljić'],
  ])(
    'preserves actual %s support label with bounded structured corroboration',
    async (part, subtitle) => {
      const [o] = await single(part!);
      expect(o.facts.sourceLabels).toContainEqual({
        field: 'subtitle',
        value: subtitle,
      });
    },
  );
  it('retains decoded entity presentation and literal punctuation', async () => {
    expect((await single('scala_und'))[0]!.facts.title).toBe('Scala & Kolacny Brothers');
    expect((await single('nights_on'))[0]!.facts.title).toContain("'27");
  });
  it('keeps the old Elvis occurrence a dated reschedule notice, separately from the new scheduled ID', async () => {
    const [old] = await single('the_elvis_story_2026');
    const [next] = await single('the_elvis_story_2027');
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
    async (part) => {
      const [o] = await single(part);
      expect(o.facts.lifecycle).toBe('cancelled');
      expect(o.facts.notices[0]!.kind).toBe('cancellation');
    },
  );
  it.each(['moritz_hohl', 'ariana_baborie', 'jerry_vsan_2027-03-18'])(
    'keeps %s sold-out independent of scheduled lifecycle',
    async (part) =>
      expect((await single(part))[0]!.facts).toMatchObject({
        availability: 'sold_out',
        lifecycle: 'scheduled',
      }),
  );
  it('does not transfer biography sold-out history or neighboring dates to current availability', async () => {
    expect((await single('azeem_'))[0]!.facts.availability).toBe('available');
    expect((await single('jerry_vsan_2027-03-17'))[0]!.facts.availability).toBe('available');
  });
  it.each([
    ['abishek_', 'https://cornershopgroup.com/event/abishek-kumar-2026'],
    ['azeem_', 'https://cornershopgroup.com/event/azeem%202026%20tour%202'],
    ['berlin_salsacongress', 'https://berlinsalsacongress.co/'],
  ])(
    'retains explicitly labelled body ticket links for %s without fetching shops',
    async (part, link) => expect((await single(part!))[0]!.ticketUrls).toContain(link),
  );
  it('retains current presale event with unknown availability and no invented ticket purchase link', async () => {
    const [o] = await single('ashe_');
    expect(o.facts.availability).toBe('unknown');
    expect(o.ticketUrls).toEqual([]);
    expect(o.facts.sourceLabels).toContainEqual({
      field: 'presale_notice',
      value: 'Bald im VVK Email-Erinnerung erhalten',
    });
  });
  it.each(['milano_', 'lune_', 'jenke_'])(
    'retains %s current replacement and literal history without inventing old occurrence',
    async (part) => {
      const [o] = await single(part);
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
  ])('expands only actual %s table shows with one-hour-relative doors', async (part, count) => {
    const rows = await single(String(part));
    expect(rows).toHaveLength(Number(count));
    expect(new Set(rows.map((o) => o.identity.occurrenceKey)).size).toBe(Number(count));
    for (const o of rows) {
      expect(o.identity.keyStrength).toBe('fallback');
      expect(o.identity.occurrenceKey).toBe(
        `${o.eventUrl}|${o.facts.schedule.show?.localDate}|${o.facts.schedule.show?.localTime}`,
      );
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
  it('keeps all 25 Holiday on Ice slots without turning “usually” into doors times', async () => {
    const before = 'Der Einlass ist jeweils 1 Stunde vorher.';
    const after = 'Der Einlass ist meistens 1 Stunde vorher.';
    const target = url('holiday_on_ice');
    const { outcome: original, requested: originalRequests } = await (baseline ??= collect());
    const { outcome, provider, requested } = await collect({
      mutate: mutation('holiday_on_ice', before, after),
    });
    expect(provider.disposition).toBe('accepted');
    expect(outcome.scopeComplete).toBe(true);
    expect(requested).toEqual(originalRequests);

    const slots = original.observations.filter((o) => o.eventUrl === target);
    expect(slots).toHaveLength(25);
    // The capture evidence and payload hash change with the edited description and doors.
    expect(
      outcome.observations
        .filter((o) => o.eventUrl === target)
        .map(({ evidence: _evidence, payloadHash: _hash, ...o }) => o),
    ).toEqual(
      slots.map(({ evidence: _evidence, payloadHash: _hash, ...o }) => ({
        ...o,
        facts: {
          ...o.facts,
          description: o.facts.description!.replace(before, after),
          schedule: { ...o.facts.schedule, doors: null },
        },
      })),
    );
    expect(outcome.observations.filter((o) => o.eventUrl !== target)).toEqual(
      original.observations.filter((o) => o.eventUrl !== target),
    );
  });
  it('keeps separately published DSO identity distinct from circus child slots', async () => {
    const [dso] = await single('roncalli_und');
    const circus = await single('roncalli_weihnachts');
    expect(circus.every((c) => c.id !== dso.id && c.eventUrl !== dso.eventUrl)).toBe(true);
  });
  it('uses two explicit Marillion dates without inventing clocks and retains actual unsplit ranges', async () => {
    const m = await single('marillion_');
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
      const r = await single(part!);
      expect(r).toHaveLength(1);
      expect(r[0]!.facts.schedule).toMatchObject({
        show: { localTime: null },
        doors: null,
        end: { localDate: end, localTime: null, instant: null, resolution: 'date_only' },
      });
    }
  });
});

it.skipIf(!available)(
  'accepts all 34 scoped starts without borrowing doors from elsewhere',
  async () => {
    const target = 'https://www.tempodrom.de/event/synthetic-table-doors/';
    const title = 'Synthetic Tempodrom performances';
    const start = '2027-02-01';
    const end = '2027-02-17';
    const data = `<script type="application/ld+json">${JSON.stringify({
      '@type': 'Event',
      url: target,
      name: title,
      description: 'Synthetic programme',
      startDate: start,
      endDate: end,
      eventStatus: 'EventScheduled',
      location: {
        name: 'Tempodrom Berlin',
        address: {
          streetAddress: 'Möckernstr. 10',
          postalCode: '10963',
          addressLocality: 'Berlin',
          addressCountry: 'DE',
        },
      },
    })}</script>`;
    const body = readFileSync(
      new URL('./fixtures/tempodrom/optional-table-doors.html', import.meta.url),
      'utf8',
    );
    const { outcome, provider, requested } = await collect({
      scope: { kind: 'date-bounded', from: start, to: end },
      mutate(graph) {
        graph.clear();
        graph.set(
          PROGRAMME,
          `<link rel="canonical" href="${PROGRAMME}">
        <h1>Programm &amp; Tickets</h1>${data}<div class="event-list-program">
        <div class="event-item" data-href="${target}">
        <a class="stretched-link" href="${target}"><h3>${title}</h3></a></div></div>`,
        );
        graph.set(
          target,
          `<link rel="canonical" href="${target}">${data}
        <div class="side-teaser-menu"><h1>${title}</h1><h2>Synthetic programme</h2>
        <dl><dt>Ort</dt><dd>Große Arena</dd></dl>
        <div class="date txt">01. Feb. 2027 bis 17. Feb. 2027</div></div>${body}`,
        );
      },
    });
    expect(requested).toEqual([PROGRAMME, target]);
    expect(outcome.diagnostics).toEqual([]);
    expect(outcome.scopeComplete).toBe(true);
    expect(provider.disposition).toBe('accepted');
    const expected = Array.from(
      { length: 17 },
      (_, i) => `2027-02-${String(i + 1).padStart(2, '0')}`,
    ).flatMap((date) =>
      ['09:05', '19:40'].map((time) => [date, time, `${target}|${date}|${time}`]),
    );
    expect(
      outcome.observations
        .map((o) => [
          o.facts.schedule.show?.localDate,
          o.facts.schedule.show?.localTime,
          o.identity.occurrenceKey,
        ])
        .sort(),
    ).toEqual(expected.sort());
    for (const o of outcome.observations) {
      expect(o.facts).toMatchObject({
        title,
        locationIds: [LARGE],
        lifecycle: 'scheduled',
        schedule: { doors: null, end: null },
      });
    }
  },
);

describe.skipIf(!available)(
  'Tempodrom controlled layout/field and source failure boundaries',
  () => {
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
        'unknown Marillion programmes',
        'marillion_',
        '2 verschiedene Programme.',
        'Verschiedene Programme.',
      ],
    ])('rejects %s without source invention', async (_name, part, from, to) => {
      const { outcome, provider, requested } = await collect({
        mutate: mutation(part!, from!, to!),
      });
      expect(requested).toContain(url(part!));
      expect(provider.disposition).toBe('quarantined');
      expect(outcome.observations.some((o) => o.eventUrl === url(part!))).toBe(false);
    });
    it('rejects a newly explicit untabled range session clock', async () => {
      const { outcome, provider } = await collect({
        mutate: mutation(
          'snooker_',
          'German Masters 2027 – Die Snooker-Elite kehrt nach Berlin zurück',
          'Spielzeiten: 19:00 Uhr',
        ),
      });
      expect(provider.disposition).toBe('quarantined');
      expect(outcome.diagnostics.map(({ code }) => code)).toContain(
        'new-range-performance-schedule',
      );
    });
    it('preserves a new untimed range with the reviewed date-only grammar and no session claims', async () => {
      const target = url('snooker_');
      const { outcome } = await collect({
        mutate(graph) {
          for (const url of [PROGRAMME, target])
            graph.set(url, graph.get(url)!.replaceAll('Snooker', 'New multi-day event'));
        },
      });
      expect(outcome.scopeComplete).toBe(true);
      const observations = outcome.observations.filter((o) => o.eventUrl === target);
      expect(observations).toHaveLength(1);
      expect(observations[0]!.facts.schedule).toMatchObject({
        show: { localTime: null },
        doors: null,
        end: { localDate: '2027-01-31', localTime: null },
      });
    });
    it('rejects duplicate literal table slots', async () => {
      const { outcome, provider } = await collect({
        mutate: mutation('roncalli_weihnachts', '15:00 + 20:00 Uhr', '15:00 + 15:00 Uhr'),
      });
      expect(provider.disposition).toBe('quarantined');
      expect(outcome.diagnostics.map(({ code }) => code)).toContain(
        'duplicate-or-empty-performance-slots',
      );
    });
    it('preserves DST uncertainty and never guesses a midnight clock', () => {
      expect(resolveBerlinCivilTime('2027-03-28', '02:30')).toMatchObject({
        resolution: 'nonexistent',
        instant: null,
        offset: null,
      });
      expect(resolveBerlinCivilTime('2027-10-31', '02:30')).toMatchObject({
        resolution: 'ambiguous',
        instant: null,
        offset: null,
      });
      expect(resolveBerlinCivilTime('2027-07-02', null)).toMatchObject({
        resolution: 'date_only',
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
          g.set(
            PROGRAMME,
            programme.slice(0, closingTitle) + badge + programme.slice(closingTitle),
          );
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
      ['jenke_von_wilmsdorff_2026', 'jenke_von_wilmsdorff_2027', '2026-04-11', '20:00', SMALL],
      ['lune_2026', 'lune_2027', '2026-04-23', '19:30', LARGE],
    ])(
      'retains independently published %s old history fields',
      async (part, parent, date, clock, room) => {
        const { outcome } = await collect();
        const old = outcome.observations.find((o) => o.eventUrl === url(part!))!;
        expect(old.facts).toMatchObject({
          kind: 'notice',
          lifecycle: 'rescheduled',
          locationIds: [room],
          schedule: { show: { localDate: date, localTime: clock } },
        });
        const parentUrl = url(parent);
        expect(old.evidence).toContainEqual(
          expect.objectContaining({
            url: parentUrl,
            captureHash: hash(baseGraph.get(parentUrl)!),
          }),
        );
        expect(
          old.facts.notices.some(
            (n) => n.kind === 'reschedule' && n.priorSchedule?.show?.localDate === date,
          ),
        ).toBe(true);
      },
    );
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
      expect(r.provider.disposition).toBe('quarantined');
      expect(r.provider.acceptedPartitions).toEqual([]);
      expect(r.outcome.scopeComplete).toBe(false);
      expect(r.outcome.observations.length).toBeGreaterThan(0);
      expect(r.outcome.diagnostics.map(({ code }) => code)).toEqual(
        expect.arrayContaining(['source-transport-failed', 'required-graph-incomplete']),
      );
    });
    it('does not accept a request cap as absence or complete termination', async () => {
      expect(tempodromRegistry.sources[0]!.maxRequests).toBe(200);
      // The entry consumes one request, so a complete listing of 200 required details exceeds 200.
      const events = Array.from({ length: 200 }, (_, i) => ({
        '@type': 'Event',
        url: `https://www.tempodrom.de/event/show-${i}/`,
        name: 'Show',
        description: '',
        startDate: '2027-04-18T19:30:00',
        endDate: '2027-04-18',
        eventStatus: 'EventScheduled',
        location: { name: 'Tempodrom' },
      }));
      const cards = events.map(
        ({ url }) => `<div class="event-item" data-href="${url}">
        <a class="stretched-link" href="${url}"><h3>Show</h3></a>
        <span class="event-info-times">Beginn: 19:30 Uhr</span></div>`,
      );
      const r = await collect({
        mutate: (graph) =>
          graph.set(
            PROGRAMME,
            `<link rel="canonical" href="${PROGRAMME}">
          <h1>Programm &amp; Tickets</h1>
          <script type="application/ld+json">${JSON.stringify(events)}</script>
          <div class="event-list-program">${cards.join('')}</div>`,
          ),
      });
      expect(r.provider.disposition).toBe('quarantined');
      expect(r.provider.acceptedPartitions).toEqual([]);
      expect(r.outcome.scopeComplete).toBe(false);
      expect(r.outcome.partitions[0]!.termination).toBe('failed');
      expect(r.outcome.diagnostics.map(({ code }) => code)).toContain('discovery-cap');
      expect(r.outcome.partitions[0]!.emptyEvidence).toEqual([]);
      expect(r.requested).toEqual([PROGRAMME]);
    });
    it('retains a continuous event on dates inside the range without expanding daily rows', async () => {
      const range = JSON.parse(
        readFileSync(
          new URL('./fixtures/tempodrom/continuous-range.json', import.meta.url),
          'utf8',
        ),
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
      const after = await collect({
        scope: { kind: 'date-bounded', from: '2027-02-01', to: null },
      });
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
  },
);

const unknownTimes = JSON.parse(
  readFileSync(new URL('./fixtures/tempodrom-audit/unknown-times.json', import.meta.url), 'utf8'),
) as { url: string; programme: string; detail: string };
describe.skipIf(!available)('Tempodrom observed tbd clocks', () => {
  function parse(programme = unknownTimes.programme, detail = unknownTimes.detail) {
    return collect({
      mutate(graph) {
        graph.clear();
        graph.set(PROGRAMME, programme);
        graph.set(unknownTimes.url, detail);
      },
    });
  }
  it('keeps the explicit date and canonical identity without inventing midnight or doors', async () => {
    const { outcome, provider } = await parse();
    expect(provider.disposition).toBe('accepted');
    expect(outcome.observations).toHaveLength(1);
    const o = outcome.observations[0]!;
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
    async (label) => {
      const { provider, outcome } = await parse(
        unknownTimes.programme.replace('Beginn: <i>tbd</i> | Einlass: <i>tbd</i>', label),
      );
      expect(provider.disposition).toBe('quarantined');
      expect(outcome.observations).toEqual([]);
    },
  );
  it('does not silently interpret a concrete midnight clock as unknown', async () => {
    const { provider, outcome } = await parse(
      unknownTimes.programme.replace(
        'Beginn: <i>tbd</i> | Einlass: <i>tbd</i>',
        'Beginn: 00:00 Uhr | Einlass: 23:00 Uhr',
      ),
    );
    expect(provider.disposition).toBe('quarantined');
    expect(outcome.observations).toEqual([]);
  });
  it('rejects a detail placeholder conflict', async () => {
    const { provider, outcome, requested } = await parse(
      unknownTimes.programme,
      unknownTimes.detail.replace('<dd><i>tbd</i></dd>', '<dd>19:00 Uhr</dd>'),
    );
    expect(requested).toContain(unknownTimes.url);
    expect(provider.disposition).toBe('quarantined');
    expect(outcome.observations).toEqual([]);
  });
});

it.skipIf(!available)(
  'proves an empty future scope from the nonempty complete listing without fetching old details',
  async () => {
    const r = await collect({ scope: { kind: 'date-bounded', from: '2030-01-01', to: null } });
    expect(r.outcome.status).toBe('success');
    expect(r.outcome.observations).toEqual([]);
    expect(r.requested).toEqual([PROGRAMME]);
    expect(r.outcome.partitions[0]!.emptyEvidence.length).toBeGreaterThan(0);
  },
);
it.skipIf(!available)(
  'fetches a production starting before the bounds to discover only explicitly published child starts',
  async () => {
    const r = await collect({
      scope: { kind: 'date-bounded', from: '2027-02-28', to: '2027-02-28' },
    });
    expect(r.outcome.status).toBe('success');
    expect(r.requested).toContain(url('holiday_on_ice'));
    expect(r.outcome.observations.length).toBeGreaterThan(0);
    expect(
      r.outcome.observations.every((o) => o.facts.schedule.show?.localDate === '2027-02-28'),
    ).toBe(true);
  },
);

// Use source keys and normalized facts; observation IDs are reconciled in a separate test.
function legacyFactHash(observations: SourceOccurrence[]) {
  const ordered = observations
    .map(({ identity, facts, eventUrl, detailUrl, ticketUrls }) => ({
      key: identity.occurrenceKey,
      facts,
      eventUrl,
      detailUrl,
      ticketUrls,
    }))
    .sort((a, b) => (a.key < b.key ? -1 : 1));
  return hash(
    canonical(
      JSON.parse(
        JSON.stringify(ordered, (key, value) =>
          key === 'evidence' || key === 'interpretation' ? undefined : value,
        ),
      ),
    ),
  );
}

it.skipIf(!available)(
  'matches the independently captured legacy output on the admitted parity cases',
  async () => {
    const cases = JSON.parse(
      readFileSync(new URL('./fixtures/tempodrom/legacy-parity.json', import.meta.url), 'utf8'),
    ) as {
      id: string;
      input: unknown;
      expected: { observations: SourceOccurrence[] };
      expectedLegacyOutputSha256: string;
    }[];
    for (const { expected, expectedLegacyOutputSha256 } of cases)
      expect(legacyFactHash(expected.observations)).toBe(expectedLegacyOutputSha256);
    await replayCases(
      installed,
      cases.map(({ expectedLegacyOutputSha256: _hash, ...replay }) => replay),
    );
  },
  120_000,
);

it.skipIf(!available)(
  'preserves all 88 keyed legacy facts from the saved 30-response programme subset',
  async () => {
    const { outcome, requested } = await (baseline ??= collect());
    expect(outcome.scopeComplete).toBe(true);
    expect(new Set(requested)).toEqual(new Set(baseGraph.keys()));
    expect(outcome.observations).toHaveLength(88);
    expect(legacyFactHash(outcome.observations)).toBe(
      'd884e03a232f308fe8fdf426bdd9195a0ca71897eb9800e9b25867ea6edc16cc',
    );
  },
);
