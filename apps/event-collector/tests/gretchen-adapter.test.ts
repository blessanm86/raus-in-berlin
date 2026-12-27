import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { describe, it, expect } from 'vitest';
import { RunIdSchema, type EvidenceRef, type CollectionScope } from '@raus-in-berlin/events';
import { parseProgramme, normalize, civilTime } from '../src/venues/gretchen/normalize.js';
import { collectGretchenSource, gretchenAdapter } from '../src/venues/gretchen/adapter.js';
import {
  gretchenRegistry,
  HOME,
  SOURCE,
  LOCATION,
  BOX1,
  BOX2,
  HUXLEYS,
} from '../src/venues/gretchen/definition.js';
import { SourceError } from '../src/sources/transport.js';
interface Case {
  id: string;
  date: string;
  title: string;
  rooms: string[];
  lineups: string[];
  badge: string[];
  promoter: string;
}
const originals = JSON.parse(
  readFileSync(new URL('./fixtures/gretchen/cases.json', import.meta.url), 'utf8'),
) as Case[];
const copy = () => structuredClone(originals),
  stamp = '2026-11-19T04:37:19.000Z',
  runId = RunIdSchema.parse('run:gretchen-test');
const scope: CollectionScope = { kind: 'date-bounded', from: '2026-11-19', to: null };
const bytes = (s: string) => Buffer.from(s),
  hash = (s: string) => createHash('sha256').update(s).digest('hex');
const evidence = (run = runId, h = 'a'.repeat(64)): EvidenceRef => ({
  sourceId: SOURCE,
  runId: run,
  url: HOME,
  captureHash: h,
  locator: 'controlled-original-node-fields',
  excerpt: null,
});
function envelope(cases: Case[] = copy()) {
  return `<!doctype html><html><body><div id="main"><div class="dates">${cases.map((c) => `<div class="gig"><div class="gig_top">${c.date}<span class="img">${c.badge.join('')}</span></div><div class="gig_main"><div class="scroll nano"><div class="text nano-content">${c.title}${c.rooms.join('')}${c.lineups.join('')}</div></div></div><p class="footer">${c.promoter}</p></div>`).join('')}</div></div><div id="footer"></div></body></html>`;
}
const parse = (cases: Case[] = copy()) => parseProgramme(bytes(envelope(cases)), HOME, evidence());
const get = (rows: ReturnType<typeof parse>, id: string | null) => rows.find((r) => r.id === id)!;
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

describe('Gretchen original selected-field regressions', () => {
  it('keeps independently specified17native occurrences and separates same-day performances/nights', () => {
    const rows = parse();
    expect(rows.map((r) => r.id)).toEqual([
      '3516',
      '3622',
      '3614',
      '3524',
      '3547',
      '3623',
      '3503',
      '3573',
      '3643',
      '3651',
      '3635',
      '3599',
      '3627',
      '3630',
      '3546',
      '3494',
      '3620',
    ]);
    expect(get(rows, '3622')).toMatchObject({ date: '2026-11-19', show: '20:30', doors: '19:30' });
    expect(get(rows, '3620')).toMatchObject({ date: '2027-11-11', show: '20:30', doors: '19:30' });
  });
  it('keeps doors-only show unknown and ignores optional calendar starts/three-hour end defaults', () => {
    const rows = parse();
    const r = normalize(get(rows, '3614'), stamp);
    expect(r.facts.schedule).toMatchObject({
      show: { resolution: 'date_only', localDate: '2026-11-20', localTime: null },
      doors: { localTime: '23:30' },
      end: null,
    });
    expect(get(rows, '3635')).toMatchObject({ date: '2027-03-19', show: null, doors: '20:00' });
    const s = envelope().replace(
      '</body>',
      '<script>var calendar={start:"2026-11-20T23:30",end:"2026-11-21T02:30"};</script></body>',
    );
    expect(parseProgramme(bytes(s), HOME, evidence()).map((r) => normalize(r, stamp))).toEqual(
      rows.map((r) => normalize(r, stamp)),
    );
  });
  it('preserves selected rooms and venue-only unspecified rooms without assuming BOX1', () => {
    const rows = parse();
    expect(get(rows, '3614').locations).toEqual([BOX1, BOX2]);
    expect(get(rows, '3643').locations).toEqual([BOX1, BOX2]);
    expect(get(rows, '3623').locations).toEqual([LOCATION]);
    expect(get(rows, '3651').locations).toEqual([LOCATION]);
    expect(get(rows, '3546').show).toBeNull();
  });
  it('retains both positively located offsite events despite stale BOX1, with no replacement identity or invented prior move', () => {
    for (const id of ['3627', '3630']) {
      const r = get(parse(), id);
      expect(r.rooms).toEqual(['BOX1']);
      expect(r.locations).toEqual([HUXLEYS]);
      expect(r.notices[0]).toMatchObject({
        kind: 'other',
        text: 'Das Konzert findet im Huxleys am Hermannplatz statt.',
        priorLocationIds: [],
        replacementOccurrenceId: null,
      });
    }
  });
  it('preserves exact cancellation/reschedule/sold-out facts and unknown ordinary lifecycle/availability', () => {
    const rows = parse();
    for (const id of ['3524', '3573']) expect(get(rows, id).lifecycle).toBe('cancelled');
    expect(get(rows, '3573').title).toBe('FELLAS');
    expect(get(rows, '3547').availability).toBe('sold_out');
    expect(get(rows, '3547').lifecycle).toBe('unknown');
    expect(get(rows, '3503').notices[0]).toMatchObject({
      kind: 'reschedule',
      text: 'Ersatztermin vom 27.05.2026',
      priorSchedule: { show: { localDate: '2026-05-27', localTime: null } },
      replacementOccurrenceId: null,
    });
    expect(get(rows, '3516')).toMatchObject({ lifecycle: 'unknown', availability: 'unknown' });
  });
  it('retains mixed raw programme labels without converting labels/live wording into a concert type', () => {
    const r = normalize(get(parse(), '3623'), stamp);
    expect(r.facts.sourceLabels).toEqual([
      { field: 'programme_label', value: 'Männerparty' },
      { field: 'programme_lineup', value: '*VVK 10,65 € inkl. Gebühren * Abendkasse tba*' },
    ]);
    expect(
      normalize(get(parse(), '3651'), stamp).facts.sourceLabels.some(
        (l) => l.field === 'programme_label',
      ),
    ).toBe(false);
    expect(normalize(get(parse(), '3546'), stamp).facts.sourceLabels).toContainEqual({
      field: 'programme_label',
      value: 'Queer Fighters Revue + Live Shows',
    });
    expect(r.ticketUrls).toEqual([]);
  });
  it('keeps identity and semantic fingerprints stable across run/capture metadata and source order; real selected clock changes fingerprint', () => {
    const a = parse(),
      b = parseProgramme(
        bytes(envelope(copy().reverse())),
        HOME,
        evidence(RunIdSchema.parse('run:other'), 'b'.repeat(64)),
      );
    for (const r of a) {
      const other = normalize(get(b, r.id), stamp),
        original = normalize(r, stamp);
      expect(other.id).toBe(original.id);
      expect(other.payloadHash).toBe(original.payloadHash);
    }
    const c = copy(),
      r = c.find((r) => r.id === '3622')!;
    r.date = r.date.replace('Show: 20.30', 'Show: 20.45');
    expect(normalize(get(parse(c), '3622'), stamp).id).toBe(normalize(get(a, '3622'), stamp).id);
    expect(normalize(get(parse(c), '3622'), stamp).payloadHash).not.toBe(
      normalize(get(a, '3622'), stamp).payloadHash,
    );
  });
  it('keeps repeated titles on separately published native IDs as distinct occurrences', () => {
    const c = copy().slice(0, 1),
      again = structuredClone(c[0]!);
    again.id = '9999';
    again.title = again.title.replaceAll('id=3516', 'id=9999');
    again.date = again.date.replace('Mi.', 'Do.').replace('18.11.2026', '19.11.2026');
    c.push(again);
    const r = parse(c);
    expect(r.map((r) => r.id)).toEqual(['3516', '9999']);
    expect(r[0]!.title).toBe(r[1]!.title);
    expect(normalize(r[0]!, stamp).id).not.toBe(normalize(r[1]!, stamp).id);
  });
  it('preserves Berlin DST gap/overlap and rejects invalid civil values', () => {
    expect(civilTime('2027-03-28', '02:30', 'original').resolution).toBe('nonexistent');
    expect(civilTime('2027-10-31', '02:30', 'original').resolution).toBe('ambiguous');
    expect(civilTime('2027-06-01', '20:00', 'original')).toMatchObject({
      instant: '2027-06-01T18:00:00.000Z',
      offset: '+02:00',
    });
    expect(() => civilTime('2027-02-29', null, 'bad')).toThrow('invalid-civil-date');
    expect(() => civilTime('2027-01-01', '24:00', 'bad')).toThrow('invalid-civil-time');
  });
  it.each([
    [
      'weekday contradiction',
      (c: Case[]) => {
        c[0]!.date = c[0]!.date.replace('Mi.', 'Do.');
      },
      'selected-weekday-conflict',
    ],
    [
      'duplicate native',
      (c: Case[]) => {
        c.push(structuredClone(c[0]!));
      },
      'duplicate-native-performance',
    ],
    [
      'hidden selected date',
      (c: Case[]) => {
        c[0]!.date = c[0]!.date.replace('class="date"', 'hidden class="date"');
      },
      'hidden-selected-fields',
    ],
    [
      'hidden badge',
      (c: Case[]) => {
        const r = c.find((r) => r.id === '3547')!;
        r.badge = r.badge.map((s) =>
          s.replace('class="rotated"', 'style="display:none" class="rotated"'),
        );
      },
      'hidden-selected-fields',
    ],
    [
      'missing cancellation badge',
      (c: Case[]) => {
        c.find((r) => r.id === '3573')!.badge = [];
      },
      'cancellation-context-conflict',
    ],
    [
      'negated cancellation',
      (c: Case[]) => {
        const r = c.find((r) => r.id === '3573')!;
        r.lineups = r.lineups.map((s) => s.replace('Leider entfällt', 'Nicht leider entfällt'));
      },
      'unsupported-cancellation-notice',
    ],
    [
      'unproved sold-out',
      (c: Case[]) => {
        c.find((r) => r.id === '3547')!.lineups = [];
      },
      'availability-context-conflict',
    ],
    [
      'offsite contradiction',
      (c: Case[]) => {
        const r = c.find((r) => r.id === '3627')!;
        r.promoter = r.promoter.replace('Gretchen @ Huxleys', 'Gretchen');
      },
      'offsite-context-conflict',
    ],
    [
      'negated selected offsite sentence',
      (c: Case[]) => {
        const r = c.find((r) => r.id === '3627')!;
        r.lineups = r.lineups.map((s) =>
          s.replace('Das Konzert findet im Huxleys', 'Nicht: Das Konzert findet im Huxleys'),
        );
      },
      'offsite-context-conflict',
    ],
    [
      'contradicted selected offsite sentence',
      (c: Case[]) => {
        const r = c.find((r) => r.id === '3630')!;
        r.lineups = r.lineups.map((s) =>
          s.replace('Hermannplatz statt.', 'Hermannplatz statt. ist falsch'),
        );
      },
      'offsite-context-conflict',
    ],
    [
      'separate negation of selected offsite sentence',
      (c: Case[]) => {
        const r = c.find((r) => r.id === '3627')!;
        r.lineups.push('<span class="lineup">Nicht korrekt.</span>');
      },
      'contradictory-selected-notice',
    ],
    [
      'false reschedule qualifier',
      (c: Case[]) => {
        const r = c.find((r) => r.id === '3503')!;
        r.lineups = r.lineups.map((s) => s.replace('27.05.2026', '27.05.2026 ist falsch'));
      },
      'unsupported-reschedule-notice',
    ],
    [
      'unrecognized reschedule suffix',
      (c: Case[]) => {
        const r = c.find((r) => r.id === '3503')!;
        r.lineups = r.lineups.map((s) => s.replace('27.05.2026', '27.05.2026 (vorläufig)'));
      },
      'unsupported-reschedule-notice',
    ],
    [
      'change in programme label',
      (c: Case[]) => {
        c[0]!.title = c[0]!.title.replace('Jazz, Fusion', 'Das Konzert wurde abgesagt.');
      },
      'unsupported-selected-change',
    ],
    [
      'unknown destination',
      (c: Case[]) => {
        const r = c.find((r) => r.id === '3627')!;
        r.lineups = r.lineups.map((s) => s.replace('Huxleys', 'Another'));
      },
      'offsite-context-conflict',
    ],
    [
      'unsupported extra note',
      (c: Case[]) => {
        c[0]!.lineups.push('<span class="lineup">Das Konzert wurde verlegt.</span>');
      },
      'unsupported-selected-change',
    ],
    [
      'reschedule incomplete',
      (c: Case[]) => {
        const r = c.find((r) => r.id === '3503')!;
        r.lineups = r.lineups.map((s) => s.replace('27.05.2026', '27.05.'));
      },
      'unsupported-reschedule-notice',
    ],
    [
      'reschedule future olddate',
      (c: Case[]) => {
        const r = c.find((r) => r.id === '3503')!;
        r.lineups = r.lineups.map((s) => s.replace('27.05.2026', '27.05.2027'));
      },
      'reschedule-date-conflict',
    ],
  ] as const)('rejects %s instead of promoting incomplete facts', (name, change, code) => {
    const c = copy();
    change(c);
    expect(() => parse(c)).toThrow(code);
  });
  it('rejects new unaccounted header/card/wrapper notice nodes', () => {
    for (const html of [
      envelope().replace(
        '<div class="gig_top">',
        '<div class="gig_top"><p class="notice">Das Konzert wurde abgesagt.</p>',
      ),
      envelope().replace(
        '<div class="gig">',
        '<div class="gig"><p class="notice">Das Konzert wurde abgesagt.</p>',
      ),
      envelope().replace(
        '<div class="scroll nano">',
        '<div class="scroll nano"><p class="notice">Das Konzert wurde abgesagt.</p>',
      ),
    ])
      expect(() => parseProgramme(bytes(html), HOME, evidence())).toThrow(
        'unsupported-selected-structure',
      );
  });
  it('requires exact identity-bearing detail route/query and consistent selected links', () => {
    for (const input of [
      'detail.php?id=3516&id=9999',
      'detail.php?id=3516&view=x',
      'https://user:pass@www.gretchen-club.de/detail.php?id=3516',
      'https://other.example/detail.php?id=3516',
    ]) {
      const c = copy();
      c[0]!.title = c[0]!.title.replace('detail.php?id=3516', input);
      expect(() => parse(c)).toThrow();
    }
    const s = envelope().replace(
      '</body>',
      '<a class="info" href="detail.php?id=99999">[INFO]</a></body>',
    );
    expect(() => parseProgramme(bytes(s), HOME, evidence())).toThrow('programme-link-closure');
  });
  it('quarantines new continuation, hidden/undated rows, unknown selected nodes, missing closure and unexplained emptiness', () => {
    const good = envelope();
    for (const [html, code] of [
      [good.replace('</html>', ''), 'truncated-programme-document'],
      [good.replace('<div id="footer"></div>', ''), 'programme-footer-cardinality'],
      [
        good.replace(
          '<div class="dates">',
          '<div class="dates"><div class="new-event">Notice</div>',
        ),
        'unsupported-programme-node',
      ],
      [
        good.replace(
          '<div class="text nano-content">',
          '<div class="text nano-content"><p>New field</p>',
        ),
        'unsupported-selected-content',
      ],
      [good.replace('<div class="gig">', '<div hidden class="gig">'), 'unsupported-programme-node'],
      [
        good.replace('</body>', '<a href="?month=2027-12">Next</a></body>'),
        'unsupported-programme-continuation',
      ],
      [envelope([]), 'empty-programme-unproven'],
    ] as const)
      expect(() => parseProgramme(bytes(html), HOME, evidence())).toThrow(code);
  });
});
describe('Gretchen callable source closure', () => {
  const incident = JSON.parse(
    readFileSync(new URL('./fixtures/gretchen/dec23-notices.json', import.meta.url), 'utf8'),
  ) as Record<'cancellation' | 'postponed' | 'replacement', Case>;

  it('keeps an identified cancellation with refund-only copy and rejects contradictory context', async () => {
    const card = incident.cancellation;
    const replay = (selected: Case) => {
      const html = envelope([originals[1]!, selected]);
      return gretchenAdapter.collect(
        { runId, scope },
        {
          clock: () => stamp,
          transport: { get: async () => result(html) },
        },
      );
    };

    const venue = await replay(card);
    expect(venue.disposition).toBe('accepted');
    const [source] = venue.sources;
    expect(source?.observations.map((row) => row.identity.nativePerformanceId)).toEqual([
      '3622',
      '3594',
    ]);
    expect(source?.observations[1]?.facts).toMatchObject({
      title: 'Trinity presents: YAEL NAIM',
      lifecycle: 'cancelled',
      locationIds: [LOCATION],
      schedule: { show: { localDate: '2027-01-22' } },
      notices: [
        {
          kind: 'cancellation',
          text: 'Tickets können da zurückgegeben werden, wo sie gekauft wurden.',
          evidence: [expect.objectContaining({ locator: expect.stringContaining('id=3594') })],
        },
      ],
    });

    for (const [change, code] of [
      [{ badge: [] }, 'cancellation-context-conflict'],
      [{ title: card.title.replace(/<\/?a\b[^>]*>/g, '') }, 'cancellation-context-conflict'],
      [
        { lineups: [...card.lineups, '<span class="lineup">Nicht korrekt.</span>'] },
        'contradictory-selected-notice',
      ],
    ] satisfies [Partial<Case>, string][]) {
      const rejected = await replay({ ...card, ...change });
      expect(rejected.disposition).toBe('quarantined');
      expect(rejected.sources[0]?.observations).toEqual([]);
      expect(rejected.sources[0]?.diagnostics.map((d) => d.code)).toContain(code);
    }
  });

  it('retains the December capture’s postponed slot and separately dated replacement', () => {
    const rows = parse([incident.postponed, incident.replacement]);
    expect(rows).toMatchObject([
      {
        id: '3650',
        date: '2027-04-16',
        lifecycle: 'postponed',
        notices: [
          {
            kind: 'postponement',
            text: 'Das Konzert wird auf den 20.05.2027 verschoben. Tickets behalten Gültigkeit oder können da zurückgegeben werden, wo sie gekauft wurden.',
            replacementOccurrenceId: null,
          },
        ],
      },
      {
        id: '3689',
        date: '2027-05-20',
        lifecycle: 'rescheduled',
        notices: [{ kind: 'reschedule', priorSchedule: { show: { localDate: '2027-04-16' } } }],
      },
    ]);
    const mismatch = {
      ...incident.postponed,
      lineups: incident.postponed.lineups.map((s) => s.replace('20.05.2027', '21.05.2027')),
    };
    expect(() => parse([mismatch, incident.replacement])).toThrow('unsupported-selected-change');
  });

  it('drops a date gap while a missing own link and unlabelled doors keep a dated card', async () => {
    const fixture = JSON.parse(
      readFileSync(new URL('./fixtures/gretchen/row-validation.json', import.meta.url), 'utf8'),
    ) as {
      missingYear: [string, string];
      noOwnLink: string;
      unusableDoors: [string, string];
    };
    const cards = copy();
    cards[0]!.date = cards[0]!.date.replace(...fixture.missingYear);
    const incomplete = cards.find((card) => card.id === '3614')!;
    incomplete.title = incomplete.title.replace(fixture.noOwnLink, '');
    incomplete.date = incomplete.date.replace(...fixture.unusableDoors);
    const html = envelope(cards);
    const venue = await gretchenAdapter.collect(
      { runId, scope: { kind: 'all-published' } },
      {
        clock: () => stamp,
        transport: { get: async () => result(html) },
      },
    );
    expect(venue.disposition).toBe('accepted');
    const [source] = venue.sources;
    expect(source?.observations).toHaveLength(16);
    expect(
      source?.observations.find((row) => row.identity.nativePerformanceId === null),
    ).toMatchObject({
      eventUrl: HOME,
      identity: { keyStrength: 'fallback' },
      facts: { schedule: { show: { localDate: '2026-11-20', localTime: null }, doors: null } },
    });
    expect(
      source?.observations.find((row) => row.identity.nativePerformanceId === '3622')?.eventUrl,
    ).toBe(`${HOME}detail.php?id=3622`);
    expect(source?.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'row-dropped-missing-date',
          evidence: [expect.objectContaining({ locator: 'row:1', captureHash: hash(html) })],
        }),
        expect.objectContaining({ code: 'programme-url-fallback' }),
        expect.objectContaining({ code: 'optional-doors-time-missing' }),
      ]),
    );
  });

  it('drops titleless cards while preserving the literal cancellation and accepting the venue', async () => {
    const fixture = JSON.parse(
      readFileSync(new URL('./fixtures/gretchen/row-validation.json', import.meta.url), 'utf8'),
    ) as {
      missingTitle: string;
      missingCancelledTitle: string;
      cancellationNotice: string;
      unknownRoom: string;
    };
    const cases = copy();
    cases.find((card) => card.id === '3622')!.title = fixture.missingTitle;
    cases.find((card) => card.id === '3524')!.title = fixture.missingCancelledTitle;
    cases.find((card) => card.id === '3614')!.rooms = [fixture.unknownRoom];
    const html = envelope(cases);
    const venue = await gretchenAdapter.collect(
      { runId, scope },
      {
        clock: () => stamp,
        transport: { get: async () => result(html) },
      },
    );
    expect(venue.disposition).toBe('accepted');
    const [source] = venue.sources;
    expect(source?.observations).toHaveLength(14);
    expect(source?.observations.map((row) => row.identity.nativePerformanceId)).not.toContain(
      '3622',
    );
    expect(source?.diagnostics.filter((d) => d.code === 'row-dropped-missing-title')).toEqual([
      expect.objectContaining({
        code: 'row-dropped-missing-title',
        evidence: [expect.objectContaining({ locator: 'row:2', captureHash: hash(html) })],
      }),
      expect.objectContaining({
        code: 'row-dropped-missing-title',
        evidence: [expect.objectContaining({ locator: 'row:4', captureHash: hash(html) })],
      }),
    ]);
    expect(source?.diagnostics).toContainEqual(
      expect.objectContaining({
        code: 'dropped-row-status-notice',
        message: fixture.cancellationNotice,
        evidence: [
          expect.objectContaining({
            locator: expect.stringContaining('id=3524'),
            captureHash: hash(html),
          }),
        ],
      }),
    );
    expect(
      source?.observations.find((row) => row.identity.nativePerformanceId === '3614')?.facts,
    ).toMatchObject({ locationIds: [LOCATION], schedule: { show: { localTime: null } } });
    expect(
      source?.diagnostics
        .filter((d) => d.evidence[0]?.locator.includes('id=3614'))
        .map((d) => d.code),
    ).toEqual(['room-fallback', 'optional-show-time-missing']);
    expect(
      source?.observations.find((row) => row.identity.nativePerformanceId === '3573')?.facts
        .notices,
    ).toEqual([expect.objectContaining({ kind: 'cancellation' })]);
  });

  it('collects the Dec 4 normal, postponed and replacement cards as distinct native occurrences', async () => {
    const cards = JSON.parse(
      readFileSync(new URL('./fixtures/gretchen/postponed.json', import.meta.url), 'utf8'),
    ) as Case[];
    const out = await collectGretchenSource(
      { runId, scope: { kind: 'date-bounded', from: '2026-12-04', to: null } },
      gretchenRegistry.sources[0]!,
      {
        clock: () => '2026-12-04T18:49:18.795Z',
        transport: { get: async () => result(envelope(cards)) },
      },
    );
    expect(
      out.diagnostics.every((d) =>
        ['room-fallback', 'optional-show-time-missing'].includes(d.code),
      ),
    ).toBe(true);
    expect(out.status).toBe('success');
    expect(out.observations.map((o) => o.identity.nativePerformanceId)).toEqual([
      '3642',
      '3560',
      '3668',
    ]);
    const [normal, postponed, replacement] = out.observations;
    expect(normal!.facts).toMatchObject({
      lifecycle: 'unknown',
      locationIds: [BOX1, BOX2],
      notices: [],
      schedule: { show: { localDate: '2026-12-04', localTime: null } },
    });
    expect(postponed!.facts).toMatchObject({
      lifecycle: 'postponed',
      availability: 'unknown',
      schedule: { show: { localDate: '2026-12-06', localTime: '20:30' } },
      notices: [
        {
          kind: 'postponement',
          text: 'Leider muss System Olympia die bevorstehenden Termine aus gesundheitlichen Gründen verschieben. Wir entschuldigen uns für etwaige Unannehmlichkeiten. Der neue Termin in Berlin ist der 2. Februar 2027. Tickets behalten ihre Gültigkeit oder können zurückgegeben werden, wo sie gekauft wurden.',
          priorSchedule: { show: { localDate: '2026-12-06', localTime: '20:30' } },
          replacementOccurrenceId: null,
        },
      ],
    });
    expect(replacement!.facts).toMatchObject({
      lifecycle: 'rescheduled',
      schedule: { show: { localDate: '2027-02-02', localTime: '20:30' } },
      notices: [{ kind: 'reschedule', text: 'Ersatztermin vom 06.12.2026' }],
    });

    const badgeOnly = {
      ...cards[1]!,
      title: cards[1]!.title.replace(/ \/\/ Postponed[^<]*/, ''),
      lineups: [],
    };
    expect(get(parse([badgeOnly]), '3560').notices[0]).toMatchObject({
      kind: 'postponement',
      text: 'Verschoben',
      replacementOccurrenceId: null,
    });
    expect(() =>
      parse([{ ...badgeOnly, badge: [...badgeOnly.badge, ...badgeOnly.badge] }]),
    ).toThrow('unsupported-selected-badge');
  });
  it('keeps an unknown badge as a row notice without blocking coverage, but rejects a bad date', async () => {
    const badge = readFileSync(
      new URL('./fixtures/gretchen/unknown-badge.html', import.meta.url),
      'utf8',
    );
    const cases = copy();
    cases.find((c) => c.id === '3622')!.badge = [badge];
    const replay = (html: string) =>
      collectGretchenSource({ runId, scope }, gretchenRegistry.sources[0]!, {
        clock: () => stamp,
        transport: { get: async () => result(html) },
      });
    const html = envelope(cases);
    const source = await replay(html);
    expect(source.status).toBe('success');
    expect(source.scopeComplete).toBe(true);
    expect(
      source.observations.find((o) => o.identity.nativePerformanceId === '3622')?.facts,
    ).toMatchObject({
      lifecycle: 'unknown',
      availability: 'unknown',
      schedule: { show: { localDate: '2026-11-19', localTime: '20:30' } },
      notices: [{ kind: 'other', text: 'Einlasshinweise folgen' }],
    });
    expect(
      source.observations.find((o) => o.identity.nativePerformanceId === '3524')?.facts.lifecycle,
    ).toBe('cancelled');
    expect(source.partitions[0]?.warnings).toContainEqual(
      expect.objectContaining({
        code: 'unrecognized-status-notice',
        evidence: [
          expect.objectContaining({
            captureHash: hash(html),
            locator: expect.stringContaining('id=3622'),
          }),
        ],
      }),
    );
    const invalid = html.replace('19.11.2026', '31.11.2026');
    const failed = await replay(invalid);
    expect(failed.scopeComplete).toBe(false);
    expect(failed.observations).toEqual([]);
    expect(failed.diagnostics).toContainEqual(
      expect.objectContaining({
        code: 'parse-invalid-civil-date',
        evidence: [expect.objectContaining({ url: HOME, captureHash: hash(invalid) })],
      }),
    );
    expect(failed.diagnostics.map((d) => d.code)).not.toContain('transport-policy');
  });
  it('uses one native HTML request and filters only after whole inventory validation', async () => {
    let calls = 0;
    const out = await collectGretchenSource({ runId, scope }, gretchenRegistry.sources[0]!, {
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
    });
    expect(calls).toBe(1);
    expect(out.status).toBe('success');
    expect(out.observations.map((o) => o.identity.nativePerformanceId)).toEqual([
      '3622',
      '3614',
      '3524',
      '3547',
      '3623',
      '3503',
      '3573',
      '3643',
      '3651',
      '3635',
      '3599',
      '3627',
      '3630',
      '3546',
      '3494',
      '3620',
    ]);
    expect(out.partitions.every((p) => p.complete)).toBe(true);
  });
  it('accepts bounded emptiness only after complete nonempty programme and rejects root/network/layout failures', async () => {
    const source = gretchenRegistry.sources[0]!,
      out = await collectGretchenSource(
        { runId, scope: { kind: 'date-bounded', from: '2030-01-01', to: null } },
        source,
        { clock: () => stamp, transport: { get: async () => result() } },
      );
    expect(out.status).toBe('success');
    expect(out.observations).toEqual([]);
    expect(out.partitions.every((p) => p.emptyEvidence.length > 0)).toBe(true);
    for (const transport of [
      {
        get: async () => {
          throw new SourceError('http', 'Controlled root failure', 503);
        },
      },
      { get: async () => result(envelope([])) },
    ]) {
      const failed = await collectGretchenSource({ runId, scope }, source, {
        clock: () => stamp,
        transport,
      });
      expect(failed.scopeComplete).toBe(false);
      expect(failed.observations).toEqual([]);
    }
  });
});
