import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { describe, it, expect } from 'vitest';
import {
  SourceIdSchema,
  RunIdSchema,
  type EvidenceRef,
  type CollectionScope,
} from '@raus-in-berlin/events';
import { parseProgramme, normalize, civilTime } from '../src/venues/columbia-theater/normalize.js';
import {
  collectColumbiaTheaterSource,
  columbiaTheaterAdapter,
} from '../src/venues/columbia-theater/adapter.js';
import {
  columbiaTheaterRegistry,
  HOME,
  SOURCE,
  LOCATION,
  METROPOL,
} from '../src/venues/columbia-theater/definition.js';
import { SourceError } from '../src/sources/transport.js';
import { emptyIdentityState } from '../src/events/identity.js';
import { emptyLifecycleState } from '../src/events/lifecycle-state.js';
import { proposeReconciliation } from '../src/events/reconcile.js';
import { exportPublicSnapshot } from '../src/snapshot/export.js';
interface Case {
  id: string;
  url: string;
  card: string;
  selected: Record<string, unknown>;
}
const originals = JSON.parse(
  readFileSync(new URL('./fixtures/columbia-theater/cases.json', import.meta.url), 'utf8'),
) as Case[];
const combinedNotice = JSON.parse(
  readFileSync(
    new URL('./fixtures/columbia-theater/combined-notice.json', import.meta.url),
    'utf8',
  ),
) as { recognized: Case[]; unknown: Case };
const nativePresentation = JSON.parse(
  readFileSync(
    new URL('./fixtures/columbia-theater/native-presentation.json', import.meta.url),
    'utf8',
  ),
) as { style: string; trailer: string };
const missingTitle = JSON.parse(
  readFileSync(new URL('./fixtures/columbia-theater/missing-title.json', import.meta.url), 'utf8'),
) as { id: string; heading: string; cancelledBadge: string; explicitHeader: string };
const copy = () => structuredClone(originals),
  stamp = '2026-11-18T19:17:12.000Z',
  runId = RunIdSchema.parse('run:columbia-theater-test');
const scope: CollectionScope = { kind: 'date-bounded', from: '2026-11-18', to: null };
const bytes = (s: string) => Buffer.from(s),
  hash = (s: string) => createHash('sha256').update(s).digest('hex');
const evidence = (run = runId, h = 'a'.repeat(64)): EvidenceRef => ({
  sourceId: SourceIdSchema.parse(SOURCE),
  runId: run,
  url: HOME,
  captureHash: h,
  locator: 'controlled-original-fields',
  excerpt: null,
});
function envelope(cases: Case[] = copy()) {
  return `<!doctype html><html><head><link rel="canonical" href="${HOME}"></head><body><section class="events">${cases.map((c) => c.card).join('')}</section><footer class="site-footer"></footer><script>const events = ${JSON.stringify(cases.map((c) => c.selected))};</script></body></html>`;
}
const parse = (cases: Case[] = copy()) => parseProgramme(bytes(envelope(cases)), HOME, evidence());
const get = (rows: ReturnType<typeof parse>, id: string) => rows.find((r) => r.id === id)!;
const result = (s = envelope()) => ({
  url: HOME,
  status: 200,
  contentType: 'text/html',
  body: bytes(s),
  attempts: 1,
  capture: {
    sha256: hash(s),
    bodyPath: '/controlled/body',
    provenancePath: '/controlled/provenance',
  },
});

describe('Columbia Theater original selected field projections', () => {
  it('keeps13distinct performances from15selected cards, two proved old-slot copies and independent native repeats', () => {
    const rows = parse();
    expect(rows.map((r) => r.id)).toEqual([
      '27927',
      '27814',
      '27576',
      '28044',
      '28175',
      '28176',
      '27515',
      '28148',
      '27826',
      '28040',
      '28126',
      '27721',
      '28356',
    ]);
    expect(get(rows, '28175').show).toBe('15:30');
    expect(get(rows, '28176').show).toBe('18:00');
    expect(get(rows, '28175').url).not.toBe(get(rows, '28176').url);
    expect(get(rows, '27721').evidence.map((e) => e.locator)).toEqual([
      'section.events a.item[data-id="27721"] + const events id=27721',
      'section.events a.item[data-id="X27721"] + const events id=X27721',
    ]);
  });
  it('uses full published date prefix only with selected weekday/day/month/year agreement; retains beyond12months', () => {
    const rows = parse();
    expect(get(rows, '27927')).toMatchObject({
      date: '2026-11-18',
      show: '18:00',
      doors: '17:00',
      title: 'Despised Icon / Carnifex / Suffocation',
    });
    expect(get(rows, '28044').date).toBe('2026-12-02');
    expect(get(rows, '28356')).toMatchObject({ date: '2027-12-12', show: '16:00', doors: '15:00' });
  });
  it('does not manufacture old years from replacement URL; retains explicit prior years and literal old text', () => {
    const rows = parse();
    expect(get(rows, '27576').notices[0]!.priorSchedule!.show!.localDate).toBe('2026-01-30');
    expect(get(rows, '27515').notices[0]!.priorSchedule!.show!.localDate).toBe('2025-12-21');
    expect(get(rows, '27721').notices[0]!.priorSchedule).toMatchObject({
      show: null,
      rawDateText: 'Mo. 23.11.',
    });
    expect(get(rows, '28126').notices[0]!.text).toBe(
      'Verschoben vom 28.11. auf den 31.03. / Tickets behalten ihre Gültigkeit.',
    );
  });
  it('retains relocation context/date-only unknown clocks and selected availability without inferring normal status or genre', () => {
    const rows = parse();
    expect(get(rows, '28040')).toMatchObject({
      location: METROPOL,
      show: null,
      doors: null,
      lifecycle: 'unknown',
    });
    expect(get(rows, '28040').notices[0]).toMatchObject({
      kind: 'relocation',
      priorLocationIds: [LOCATION],
      replacementOccurrenceId: null,
    });
    expect(get(rows, '28148').availability).toBe('sold_out');
    const o = normalize(get(rows, '27927'), stamp);
    expect(o.facts.lifecycle).toBe('unknown');
    expect(o.facts.availability).toBe('unknown');
    expect(o.facts.sourceLabels.every((l) => !['event_type', 'genre'].includes(l.field))).toBe(
      true,
    );
    expect(o.ticketUrls).toEqual([]);
  });
  it('ignores only the witnessed undated advocacy banner, not another dated programme row', () => {
    const banner =
      '<a class="boycott-item item" href="https://www.columbiahalle.berlin/aufruf.html"><h2 class="item-title">US-Waren Boykott</h2></a>';
    const s = envelope().replace('<section class="events">', '<section class="events">' + banner);
    expect(parseProgramme(bytes(s), HOME, evidence())).toHaveLength(13);
    expect(() =>
      parseProgramme(
        bytes(
          s.replace(
            'US-Waren Boykott</h2>',
            'US-Waren Boykott</h2><div class="item-date">20 Nov</div>',
          ),
        ),
        HOME,
        evidence(),
      ),
    ).toThrow('unsupported-programme-link');
  });
  it('rejects newly undated programme-shaped links and non-anchor nodes instead of silently excluding notices', () => {
    for (const html of [
      '<a class="item" href="/event/new-notice/"><h2 class="item-title">New notice</h2></a>',
      '<div class="item"><h2 class="item-title">New notice</h2></div>',
    ])
      expect(() =>
        parseProgramme(
          bytes(envelope().replace('<section class="events">', '<section class="events">' + html)),
          HOME,
          evidence(),
        ),
      ).toThrow(/unsupported-programme-(link|node)/);
  });
  it('maps only a positively selected cancellation flag/visible label and rejects unaudited or negated cancellation text', () => {
    const c = copy(),
      r = c[1]!;
    r.card = r.card
      .replace('data-c="0"', 'data-c="1"')
      .replace('</a>', '<div class="item-status">Abgesagt / Canceled</div></a>');
    (r.selected.status as { c: number }).c = 1;
    expect(get(parse(c), '27814').lifecycle).toBe('cancelled');
    (r.selected.status as { info: string }).info =
      '<p>Das Konzert wurde verschoben. Neues Datum tba</p>';
    expect(get(parse(c), '27814')).toMatchObject({
      date: '2026-11-19',
      notices: [
        {
          kind: 'postponement',
          text: 'Das Konzert wurde verschoben. Neues Datum tba',
          replacementOccurrenceId: null,
        },
      ],
    });
    for (const info of [
      '<p>nicht abgesagt</p>',
      '<p>not canceled</p>',
      '<p>Veranstaltung abgesagt</p>',
    ]) {
      (r.selected.status as { info: string | false }).info = info;
      expect(() => parse(c)).toThrow('unaudited-cancellation-notice');
    }
  });
  it('drops a contradictory destination date without inventing a replacement date', () => {
    const c = copy(),
      r = c.find((r) => r.id === '28040')!;
    r.selected.new_link = String(r.selected.new_link).replace('2027-02-05', '2027-02-06');
    expect(get(parse(c), '28040')).toMatchObject({
      location: null,
      warnings: expect.arrayContaining([
        expect.objectContaining({ code: 'row-dropped-unresolved-relocation' }),
      ]),
    });
  });
  it('keeps fingerprints stable across run/capture evidence, while changed selected clocks change payload under same native ID', () => {
    const a = parse(),
      b = parseProgramme(
        bytes(envelope()),
        HOME,
        evidence(RunIdSchema.parse('run:other'), 'b'.repeat(64)),
      );
    expect(normalize(get(a, '27721'), stamp).payloadHash).toBe(
      normalize(get(b, '27721'), stamp).payloadHash,
    );
    const c = copy(),
      row = c.find((r) => r.id === '27814')!;
    row.selected.headerDate = 'Do. 19.11. um 20:30 / Einlass 19:00';
    const changed = get(parse(c), '27814'),
      before = normalize(get(a, '27814'), stamp),
      after = normalize(changed, stamp);
    expect(after.id).toBe(before.id);
    expect(after.payloadHash).not.toBe(before.payloadHash);
  });
  it('preserves Berlin date-only/DST gap/overlap and rejects invalid civil values', () => {
    expect(civilTime('2027-03-28', '02:30', 'original').resolution).toBe('nonexistent');
    expect(civilTime('2027-10-31', '02:30', 'original').resolution).toBe('ambiguous');
    expect(civilTime('2027-02-05', null, 'original').resolution).toBe('date_only');
    expect(() => civilTime('2027-02-29', null, 'bad')).toThrow('invalid-civil-date');
    expect(() => civilTime('2027-01-01', '24:00', 'bad')).toThrow('invalid-civil-time');
  });
  it.each([
    [
      'URL date',
      (c: Case[]) => {
        c[1]!.card = c[1]!.card.replace('20261119-', '20261120-');
      },
      'selected-full-date-conflict',
    ],
    [
      'URL credentials',
      (c: Case[]) => {
        c[1]!.card = c[1]!.card.replace(
          'https://columbia-theater.de/event/',
          'https://user:pass@columbia-theater.de/event/',
        );
      },
      'unsafe-official-url',
    ],
    [
      'selected weekday',
      (c: Case[]) => {
        c[1]!.selected.headerDate = 'Fr. 19.11. um 20:00 / Einlass 19:00';
      },
      'selected-full-date-conflict',
    ],
    [
      'explicit header year',
      (c: Case[]) => {
        const r = c.find((r) => r.id === '28356')!;
        r.selected.headerDate = 'So. 12.12.28 um 16:00 / Einlass 15:00';
      },
      'selected-full-date-conflict',
    ],
    [
      'visible year',
      (c: Case[]) => {
        const r = c.find((r) => r.id === '28356')!;
        r.card = r.card.replace('>2027<', '>2028<');
      },
      'card-explicit-year-conflict',
    ],
    [
      'card day',
      (c: Case[]) => {
        c[1]!.card = c[1]!.card.replace('>19<', '>20<');
      },
      'card-selected-date-conflict',
    ],
    [
      'selected status',
      (c: Case[]) => {
        c[1]!.card = c[1]!.card.replace('data-p="0"', 'data-p="1"');
      },
      'selected-status-attribute-conflict',
    ],
    [
      'soldout text',
      (c: Case[]) => {
        const r = c.find((r) => r.id === '28148')!;
        r.card = r.card.replace('Sold Out', 'Available');
      },
      'selected-availability-conflict',
    ],
    [
      'reschedule target',
      (c: Case[]) => {
        const r = c.find((r) => r.id === '27576')!;
        (r.selected.status as { info: string }).info =
          '<p>Verschoben vom 30.01.26 auf den 21.11. / Tickets behalten ihre Gültigkeit.</p>';
      },
      'reschedule-selected-date-conflict',
    ],
    [
      'extra change',
      (c: Case[]) => {
        const r = c.find((r) => r.id === '27576')!;
        (r.selected.status as { info: string }).info =
          '<p>Verschoben vom 30.01.26 auf den 20.11. / Tickets behalten ihre Gültigkeit. Verlegt nach woanders.</p>';
      },
      'unsupported-reschedule-notice',
    ],
    [
      'orphan placeholder',
      (c: Case[]) => {
        c.splice(
          c.findIndex((r) => r.id === '27721'),
          1,
        );
      },
      'unproven-reschedule-copy',
    ],
    [
      'placeholder target year',
      (c: Case[]) => {
        const r = c.find((r) => r.id === 'X27721')!;
        r.card = r.card.replace('Oktober 2027', 'Oktober 2028');
      },
      'placeholder-target-year-conflict',
    ],
    [
      'placeholder title',
      (c: Case[]) => {
        const r = c.find((r) => r.id === 'X27721')!;
        r.card = r.card.replace('Skipinnish', 'Different band');
      },
      'unproven-reschedule-copy',
    ],
    [
      'duplicate native',
      (c: Case[]) => {
        c.push(structuredClone(c[1]!));
      },
      'duplicate-projection-id',
    ],
  ] as const)('rejects unsupported or contradictory %s', (name, mutate, code) => {
    const c = copy();
    mutate(c);
    expect(() => parse(c)).toThrow(code);
  });
  it('rejects newly advertised pagination routes outside the current section without guessing or fetching them', () => {
    for (const href of ['/?paged=2', '/events/2/'])
      expect(() =>
        parseProgramme(
          bytes(envelope().replace('</body>', `<a href="${href}">More</a></body>`)),
          HOME,
          evidence(),
        ),
      ).toThrow('unsupported-programme-continuation');
  });
  it('accepts the independently captured advocacy-only style and CDN trailer while rejecting arbitrary style or programme markup', () => {
    const good =
      envelope().replace(
        '<section class="events">',
        `<section class="events"><style>${nativePresentation.style}</style>`,
      ) + nativePresentation.trailer;
    expect(parseProgramme(bytes(good), HOME, evidence())).toHaveLength(13);
    expect(() =>
      parseProgramme(
        bytes(good.replace('.boycott-item .item-support-row', '.item')),
        HOME,
        evidence(),
      ),
    ).toThrow('unsupported-programme-node');
    expect(() =>
      parseProgramme(
        bytes(good.replace('</style>', '</style><div class="item">New notice</div>')),
        HOME,
        evidence(),
      ),
    ).toThrow('unsupported-programme-node');
  });
  it('accepts only the witnessed fully closed CDN comment trailer without changing selected facts', () => {
    const trailer =
      '<!-- Cache Enabler by KeyCDN @ Thu, 19 Nov 2026 00:10:17 GMT (https-index.html) -->';
    expect(parseProgramme(bytes(envelope() + trailer), HOME, evidence()).map((r) => r.id)).toEqual([
      '27927',
      '27814',
      '27576',
      '28044',
      '28175',
      '28176',
      '27515',
      '28148',
      '27826',
      '28040',
      '28126',
      '27721',
      '28356',
    ]);
  });
  it.each([
    '<!-- unclosed cache',
    '<!-- unclosed cache </html>',
    'extra text',
    '<div class="item">another programme</div>',
  ])('rejects incomplete or non-comment document suffix: %s', (suffix) => {
    expect(() => parseProgramme(bytes(envelope() + suffix), HOME, evidence())).toThrow(
      'truncated-programme-document',
    );
  });
  it('requires closed nonempty card/projection/footer/document graph and rejects new continuation', () => {
    const good = envelope();
    for (const [html, code] of [
      [good.replace('</html>', ''), 'truncated-programme-document'],
      [good.replace('<footer class="site-footer"></footer>', ''), 'programme-footer-cardinality'],
      [
        good.replace(
          '<section class="events">',
          '<section class="events"><a class="next-page" href="/?page=2">More</a>',
        ),
        'unsupported-programme-continuation',
      ],
      [envelope([]), 'invalid-programme-projection'],
    ] as const)
      expect(() => parseProgramme(bytes(html), HOME, evidence())).toThrow(code);
  });
  it('rejects hidden selected fields, orphan projections and out-of-order ordinary dates', () => {
    const c = copy();
    c[1]!.card = c[1]!.card.replace('class="item-title"', 'hidden class="item-title"');
    expect(() => parse(c)).toThrow('selected-title-cardinality');
    const s = envelope().replace(/<a[^>]+data-id="27814"[\s\S]*?<\/a>/, '');
    expect(() => parseProgramme(bytes(s), HOME, evidence())).toThrow(
      'programme-card-projection-closure',
    );
    const swap = copy();
    [swap[0], swap[1]] = [swap[1]!, swap[0]!];
    expect(() => parse(swap)).toThrow('programme-order-conflict');
  });
});

describe('Columbia Theater callable source coverage', () => {
  it('withdraws a previously published Lido move but keeps an ordinary missing listing', async () => {
    const moved = JSON.parse(
      readFileSync(
        new URL('./fixtures/columbia-theater/lido-relocation.json', import.meta.url),
        'utf8',
      ),
    ) as Case;
    const before = {
      ...moved,
      card: moved.card
        .replace('data-m="1"', 'data-m="0"')
        .replace('<div class="item-status">Verlegt / Relocated</div>', ''),
      selected: {
        id: 28021,
        status: { p: 0, pp: 0, m: 0, c: 0, s: 0, info: false },
        headerDate: 'Mi. 20.01.',
      },
    };
    const cards = (card: Case) => {
      const values = copy();
      values.splice(
        values.findIndex(({ id }) => id === '27826'),
        0,
        card,
      );
      return values;
    };
    const registry = columbiaTheaterRegistry;
    const initial = {
      schemaVersion: 1 as const,
      revision: 1,
      registry,
      venues: registry.venues,
      locations: registry.locations,
      sourceOccurrences: [],
      occurrences: [],
      revisions: [],
      runs: [],
      identity: emptyIdentityState(),
      lifecycle: emptyLifecycleState(),
    };
    const apply = async (
      master: typeof initial | ReturnType<typeof proposeReconciliation>['master'],
      cases: Case[],
      suffix: string,
      now: string,
    ) => {
      const id = RunIdSchema.parse(`run:columbia-lido-${suffix}`);
      const outcome = await columbiaTheaterAdapter.collect(
        { runId: id, scope },
        {
          clock: () => now,
          transport: { get: async () => result(envelope(cases)) },
        },
      );
      expect(outcome.disposition).toBe('accepted');
      return proposeReconciliation({
        master,
        report: {
          schemaVersion: 1,
          runId: id,
          startedAt: now,
          finishedAt: now,
          registry,
          results: [outcome],
        },
      }).master;
    };
    const previous = await apply(initial, cards(before), 'current', stamp);
    const prior = exportPublicSnapshot(previous, { now: stamp });
    const oldCard = prior.events.find((e) => e.title === 'Kauta');
    expect(oldCard).toMatchObject({ locationIds: [LOCATION], freshness: { state: 'current' } });
    const ordinary = previous.sourceOccurrences.find(
      (o) => o.identity.nativePerformanceId === '28356',
    )!;
    const ordinaryId = previous.occurrences.find((o) =>
      o.sourceOccurrenceIds.includes(ordinary.id),
    )?.id;
    expect(prior.events.some((e) => e.id === ordinaryId)).toBe(true);

    const now = '2026-11-19T19:17:12.000Z';
    const current = await apply(
      previous,
      cards(moved).filter((c) => c.id !== '28356'),
      'moved',
      now,
    );
    const publicAfter = exportPublicSnapshot(current, { now });
    expect(publicAfter.events.some((e) => e.id === oldCard?.id || e.title === 'Kauta')).toBe(false);
    expect(publicAfter.events.find((e) => e.id === ordinaryId)?.freshness.state).toBe('missing');
    expect(current.occurrences.find((e) => e.id === oldCard?.id)).toMatchObject({
      facts: {
        locationIds: ['location:columbia-theater-offsite-lido'],
        notices: [{ kind: 'relocation', text: 'Das Konzert wurde ins Lido verlegt.' }],
      },
      freshness: { state: 'current' },
    });
  });

  it('accepts a proven Lido move as offsite and still drops conflicting destination evidence', async () => {
    const moved = JSON.parse(
      readFileSync(
        new URL('./fixtures/columbia-theater/lido-relocation.json', import.meta.url),
        'utf8',
      ),
    ) as Case & {
      linkedMove: { cardUpdate: string; notice: string; venue: string; label: string };
    };
    const cases = copy();
    cases.splice(
      cases.findIndex(({ id }) => id === '27826'),
      0,
      moved,
    );
    const collect = (cards: Case[]) =>
      columbiaTheaterAdapter.collect(
        { runId, scope },
        { clock: () => stamp, transport: { get: async () => result(envelope(cards)) } },
      );
    const previous = await collect(copy());
    const current = await collect(cases);
    expect(current.disposition).toBe('accepted');
    const offsite = current.sources[0]!.observations.find(
      (row) => row.identity.nativePerformanceId === moved.id,
    );
    expect(offsite?.facts).toMatchObject({
      title: 'Kauta',
      locationIds: ['location:columbia-theater-offsite-lido'],
      notices: [{ kind: 'relocation', text: 'Das Konzert wurde ins Lido verlegt.' }],
    });
    expect(
      current.sources[0]!.observations.filter((row) => row !== offsite).map(
        (row) => row.identity.nativePerformanceId,
      ),
    ).toEqual(previous.sources[0]!.observations.map((row) => row.identity.nativePerformanceId));
    expect(
      current.sources[0]!.diagnostics.filter((d) => d.code.startsWith('row-dropped-')),
    ).toEqual([]);

    const { link, venue, label } = JSON.parse(
      readFileSync(
        new URL(
          './fixtures/columbia-theater/relocation-destination-conflict.json',
          import.meta.url,
        ),
        'utf8',
      ),
    );
    moved.selected.new_link = link;
    moved.selected.new_venue = venue;
    moved.selected.new_link_label = label;
    const conflicting = await collect(cases);
    expect(conflicting.disposition).toBe('accepted');
    expect(conflicting.sources[0]!.observations.map((row) => row.id)).toEqual(
      previous.sources[0]!.observations.map((row) => row.id),
    );
    expect(conflicting.sources[0]!.diagnostics).toContainEqual({
      code: 'dropped-row-status-notice',
      message: 'Das Konzert wurde ins Lido verlegt.',
      evidence: [expect.objectContaining({ locator: expect.stringContaining('28021') })],
    });
    expect(
      conflicting.sources[0]!.diagnostics.filter((d) => d.code.startsWith('row-dropped-')),
    ).toEqual([expect.objectContaining({ code: 'row-dropped-unresolved-relocation' })]);

    const { linkedMove } = moved;
    moved.card = moved.card.replace('</a>', `${linkedMove.cardUpdate}</a>`);
    Object.assign(moved.selected, {
      status: { p: 0, pp: 0, m: 1, c: 0, s: 0, info: linkedMove.notice },
      new_venue: linkedMove.venue,
      new_link: 'https://www.lido-berlin.de/events/2027-01-20-kauta',
      new_link_label: linkedMove.label,
    });
    expect(get(parse(cases), moved.id).location).toBe('location:columbia-theater-offsite-lido');
    const linked = moved.selected.new_link;
    moved.selected.new_link = 'https://www.lido-berlin.de/events/2027-01-21-kauta';
    expect(get(parse(cases), moved.id).location).toBeNull();
    moved.selected.new_link = linked;
    moved.card = moved.card.replace('>Lido</div>', '>Metropol</div>');
    expect(get(parse(cases), moved.id).location).toBeNull();
  });

  it.each(['title', 'date', 'url'])(
    'handles a missing %s without losing the closed programme',
    async (field) => {
      const cases = copy();
      const card = cases.find(({ id }) => id === missingTitle.id)!;
      expect(card.card).toContain(`>${missingTitle.heading}</h2>`);
      if (field === 'title')
        card.card = card.card.replace(`>${missingTitle.heading}</h2>`, '></h2>');
      else card.card = card.card.replace(/href="[^"]+"/, '');
      if (field === 'url') card.selected.headerDate = missingTitle.explicitHeader;
      card.card = card.card
        .replace('data-c="0"', 'data-c="1"')
        .replace('</a>', `<div class="item-status">${missingTitle.cancelledBadge}</div></a>`);
      (card.selected.status as { c: number }).c = 1;
      const page = result(envelope(cases));
      const collect = (response: typeof page) =>
        columbiaTheaterAdapter.collect(
          { runId, scope },
          { clock: () => stamp, transport: { get: async () => response } },
        );
      const control = await collect(result());
      const actual = await collect(page);
      expect(control.disposition).toBe('accepted');
      expect(actual.disposition).toBe('accepted');
      if (field === 'url') {
        expect(
          actual.sources[0]!.observations.find(
            (row) => row.identity.nativePerformanceId === missingTitle.id,
          ),
        ).toMatchObject({
          eventUrl: HOME,
          facts: {
            lifecycle: 'cancelled',
            schedule: {
              show: { localDate: '2026-11-19', localTime: null },
              doors: { localTime: '19:00' },
            },
          },
        });
        expect(actual.sources[0]!.diagnostics.map((d) => d.code)).toContain('unusable-event-clock');
        return;
      }
      expect(
        actual.sources[0]!.observations.map((row) => row.identity.nativePerformanceId),
      ).toEqual(
        control.sources[0]!.observations.map((row) => row.identity.nativePerformanceId).filter(
          (id) => id !== missingTitle.id,
        ),
      );
      expect(actual.sources[0]!.diagnostics).toContainEqual({
        code: `row-dropped-missing-${field}`,
        message: `missing ${field}`,
        evidence: [expect.objectContaining({ captureHash: page.capture.sha256, locator: 'row:2' })],
      });
      expect(actual.sources[0]!.diagnostics).toContainEqual({
        code: 'dropped-row-status-notice',
        message: missingTitle.cancelledBadge,
        evidence: [
          expect.objectContaining({
            captureHash: page.capture.sha256,
            locator: expect.stringContaining(missingTitle.id),
          }),
        ],
      });
    },
  );

  it('accepts a dated move and reschedule without a separate old-slot card', async () => {
    const out = await columbiaTheaterAdapter.collect(
      { runId, scope },
      {
        clock: () => stamp,
        transport: { get: async () => result(envelope(combinedNotice.recognized)) },
      },
    );
    expect(out.sources[0]!.diagnostics.map((d) => d.code)).toEqual([]);
    expect(out.disposition).toBe('accepted');
    const rows = out.sources[0]!.observations;
    expect(rows.map((r) => r.identity.occurrenceKey)).toEqual([
      'columbia-theater:27826',
      'columbia-theater:28023',
      'columbia-theater:28330',
    ]);
    expect(rows.map((r) => r.facts.locationIds)).toEqual([
      ['location:columbia-theater'],
      ['location:columbia-theater-offsite-frannz'],
      ['location:columbia-theater-offsite-hole44'],
    ]);
    expect(rows.map((r) => r.facts.notices.map((n) => n.kind))).toEqual([
      ['reschedule'],
      ['relocation'],
      ['reschedule'],
    ]);
    expect(rows[0]!.facts.schedule.show).toMatchObject({
      localDate: '2027-01-24',
      localTime: '20:00',
    });
    const combined = rows[2]!.facts;
    expect(combined).toMatchObject({
      lifecycle: 'rescheduled',
      schedule: { show: { localDate: '2027-03-17', localTime: null }, doors: null },
      notices: [
        {
          text: 'Verschoben und verlegt ins Hole44 auf den 17.03.2027',
          priorSchedule: { show: null, rawDateText: 'Sa. 28.11.' },
          replacementOccurrenceId: null,
        },
      ],
    });
  });
  it('rejects a combined notice that negates the typed move and reschedule', async () => {
    const out = await columbiaTheaterAdapter.collect(
      { runId, scope },
      {
        clock: () => stamp,
        transport: {
          get: async () => result(envelope([...combinedNotice.recognized, combinedNotice.unknown])),
        },
      },
    );
    expect(out.disposition).toBe('quarantined');
    expect(out.sources[0]!.diagnostics.map((d) => d.code)).toContain('unsupported-combined-status');
    expect(out.sources[0]!.observations).toEqual([]);
  });
  it('requires a published old-slot copy to match the combined move and reschedule', () => {
    const current = combinedNotice.recognized.find((c) => c.id === '28330')!;
    const old = {
      ...current,
      id: 'X28330',
      card: current.card
        .replace('data-id="28330"', 'data-id="X28330"')
        .replace('data-pp="0"', 'data-pp="1"')
        .replace('>17<', '>28<')
        .replace('>Mär<', '>Nov<')
        .replace('</a>', '<div class="item-status-update-content">17. März 2027</div></a>'),
      selected: {
        ...current.selected,
        id: 'X28330',
        status: { ...(current.selected.status as object), pp: 1 },
      },
    };
    expect(parse([old, current])).toHaveLength(1);
    expect(() =>
      parse([{ ...old, card: old.card.replace('Dominik Hartz', 'Conflicting title') }, current]),
    ).toThrow('unproven-reschedule-copy');
    expect(() =>
      parse([{ ...current, selected: { ...current.selected, headerDatePrev: 'Sa. 31.11.' } }]),
    ).toThrow('invalid-civil-date');
  });
  it('accepts an untyped visible badge as a literal notice', async () => {
    const badge = readFileSync(
      new URL('./fixtures/columbia-theater/unknown-badge.html', import.meta.url),
      'utf8',
    );
    const cases = copy();
    const card = cases.find((c) => c.id === '27814')!;
    card.card = card.card.replace('</a>', `${badge}</a>`);
    const out = await columbiaTheaterAdapter.collect(
      { runId, scope },
      { clock: () => stamp, transport: { get: async () => result(envelope(cases)) } },
    );
    expect(out.disposition).toBe('accepted');
    expect(
      out.sources[0]!.observations.find((o) => o.identity.nativePerformanceId === '27814')?.facts,
    ).toMatchObject({
      lifecycle: 'unknown',
      availability: 'unknown',
      schedule: { show: { localDate: '2026-11-19', localTime: '20:00' } },
      notices: [{ kind: 'other', text: 'Abendprogramm folgt' }],
    });
    expect(out.sources[0]!.diagnostics).toContainEqual(
      expect.objectContaining({
        code: 'unrecognized-status-notice',
        evidence: [expect.objectContaining({ locator: expect.stringContaining('27814') })],
      }),
    );
  });
  it('closes the single atomic source through real runtime gates and filters only after full inventory validation', async () => {
    let calls = 0;
    const out = await collectColumbiaTheaterSource(
      { runId, scope: { kind: 'date-bounded', from: '2027-01-01', to: null } },
      columbiaTheaterRegistry.sources[0]!,
      {
        clock: () => stamp,
        transport: {
          get: async (url, _signal, budget, representation) => {
            calls++;
            expect(url).toBe(HOME);
            expect(representation).toBe('html');
            if (budget) budget.remainingRequests--;
            return result();
          },
        },
      },
    );
    expect(calls).toBe(1);
    expect(out.status).toBe('success');
    expect(out.scopeComplete).toBe(true);
    expect(out.observations.map((o) => o.identity.nativePerformanceId)).toEqual([
      '28148',
      '27826',
      '28040',
      '28126',
      '27721',
      '28356',
    ]);
    expect(out.partitions.every((p) => p.complete)).toBe(true);
  });
  it('allows bounded emptiness only after complete nonempty inventory proof and quarantines root failure', async () => {
    const source = columbiaTheaterRegistry.sources[0]!,
      out = await collectColumbiaTheaterSource(
        { runId, scope: { kind: 'date-bounded', from: '2030-01-01', to: null } },
        source,
        { clock: () => stamp, transport: { get: async () => result() } },
      );
    expect(out.status).toBe('success');
    expect(out.observations).toEqual([]);
    expect(out.partitions.every((p) => p.emptyEvidence.length > 0)).toBe(true);
    const failed = await collectColumbiaTheaterSource({ runId, scope }, source, {
      clock: () => stamp,
      transport: {
        get: async () => {
          throw new SourceError('http', 'Controlled root failure', 503);
        },
      },
    });
    expect(failed.status).toBe('failed');
    expect(failed.scopeComplete).toBe(false);
    expect(failed.observations).toEqual([]);
  });
});
