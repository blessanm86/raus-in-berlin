import { parseDocument } from 'htmlparser2';
import { findAll, getOuterHTML } from 'domutils';
import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import {
  RunIdSchema,
  SourceOccurrenceSchema,
  type CollectionScope,
  type SourceOutcome,
} from '@raus-in-berlin/events';
import {
  columbiahalleRegistry,
  DE,
  EN,
  SOURCE,
  LOCATION,
} from '../src/venues/columbiahalle/definition.js';
import {
  collectColumbiahalleSource,
  columbiahalleAdapter,
} from '../src/venues/columbiahalle/adapter.js';
import { hash } from '../src/venues/columbiahalle/normalize.js';
import { berlinTime } from '../src/venues/columbiahalle/time.js';
import type { SourceResult } from '../src/sources/transport.js';
const fixture = JSON.parse(
  readFileSync(
    new URL('./fixtures/columbiahalle-audit/source-projections.json', import.meta.url),
    'utf8',
  ),
) as {
  programme: { de: string; en: string };
  expected: { nativeId: string; date: string; title: string; doors: string; show: string }[];
};
const runId = RunIdSchema.parse('run:columbiahalle-fixture'),
  stamp = '2026-11-16T06:51:06.306Z',
  source = columbiahalleRegistry.sources[0]!;
const result = (url: string, body: string): SourceResult => ({
  url,
  status: 200,
  contentType: 'text/html; charset=UTF-8',
  body: Buffer.from(body),
  attempts: 1,
  capture: {
    sha256: hash(body),
    bodyPath: '/ignored/projection',
    provenancePath: '/ignored/projection-proof',
  },
});
async function collect(
  options: {
    mutate?: (g: Map<string, string>) => void;
    scope?: CollectionScope;
    previous?: SourceOutcome;
    fail?: string;
    cap?: number;
  } = {},
) {
  const graph = new Map([
      [DE, fixture.programme.de],
      [EN, fixture.programme.en],
    ]),
    requested: string[] = [],
    budgets: unknown[] = [];
  options.mutate?.(graph);
  const outcome = await collectColumbiahalleSource(
    { runId, scope: options.scope ?? { kind: 'all-published' } },
    source,
    {
      clock: () => stamp,
      ...(options.previous ? { previousSources: new Map([[SOURCE, options.previous]]) } : {}),
      transport: {
        async get(url, _signal, budget, representation) {
          expect(representation).toBe('html');
          requested.push(url);
          budgets.push(budget);
          if (budget) budget.remainingRequests--;
          if (url === options.fail) throw Error('Controlled late root failure');
          const body = graph.get(url);
          if (body === undefined) throw Error('Controlled missing source');
          return result(url, body);
        },
      },
    },
    { maxRequests: options.cap ?? 12 },
  );
  return { outcome, requested, budgets };
}
const row = (o: SourceOutcome, id: string) =>
  o.observations.find((o) => o.identity.nativePerformanceId === id)!;
describe('Columbiahalle exact required-field source projections', () => {
  it('drops one undated bilingual slot and keeps an anchorless slot with null optional show time', async () => {
    const { fieldGaps } = JSON.parse(
      readFileSync(
        new URL('./fixtures/columbiahalle-audit/missing-title.json', import.meta.url),
        'utf8',
      ),
    );
    const { outcome } = await collect({
      mutate(graph) {
        for (const [url, html] of graph) {
          const doc = parseDocument(html);
          const anchor = findAll(
            (n) => 'attribs' in n && n.attribs.id === `event_${fieldGaps.noOwnAnchor}`,
            doc.children,
          )[0]!;
          const domClock = findAll(
            (n) => 'attribs' in n && n.attribs.class?.split(' ').includes('zeit') === true,
            anchor.parent!.children,
          )[0]!;
          const clock = getOuterHTML(domClock);
          const original = getOuterHTML(anchor.parent!);
          const complete = getOuterHTML(doc);
          delete anchor.attribs.id;
          const changed = getOuterHTML(anchor.parent!).replace(
            clock,
            clock.replace('20:00', fieldGaps.unusableClock),
          );
          const result = complete
            .replace(original, changed)
            .replace(`class="event_datum_tag">${fieldGaps.undated}<`, `class="event_datum_tag"><`);
          graph.set(url, result);
        }
      },
    });
    expect(outcome.status).toBe('success');
    expect(outcome.observations).toHaveLength(11);
    expect(row(outcome, '9766')).toBeUndefined();
    expect(outcome.observations.find((o) => o.facts.title === 'Apsilon')).toMatchObject({
      eventUrl: DE,
      identity: { keyStrength: 'fallback' },
      facts: {
        schedule: {
          show: { localDate: '2026-11-18', localTime: null },
          doors: { localTime: '18:30' },
        },
      },
    });
    expect(row(outcome, '9683').eventUrl).toBe(`${DE}#event_9683`);
    expect(outcome.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'row-dropped-missing-date',
          evidence: [expect.objectContaining({ locator: 'row:1' })],
        }),
        expect.objectContaining({ code: 'programme-url-fallback' }),
        expect.objectContaining({ code: 'missing-show-time' }),
      ]),
    );
  });
  it('uses the other official language when available and drops a title missing from both only once', async () => {
    const missing = JSON.parse(
      readFileSync(
        new URL('./fixtures/columbiahalle-audit/missing-title.json', import.meta.url),
        'utf8',
      ),
    ) as { id: string; heading: string; relocation: string };
    const blank = (html: string) => {
      expect(html).toContain(missing.heading);
      return html.replace(missing.heading, '<h2></h2>');
    };
    const de = blank(
      fixture.programme.de.replace(
        missing.heading,
        `${missing.heading}<p>${missing.relocation}</p>`,
      ),
    );
    const run = (en: string) =>
      columbiahalleAdapter.collect(
        { runId, scope: { kind: 'all-published' } },
        {
          clock: () => stamp,
          transport: { get: async (url) => result(url, url === DE ? de : en) },
        },
      );
    const fallback = await run(fixture.programme.en);
    expect(fallback.disposition).toBe('accepted');
    expect(row(fallback.sources[0]!, missing.id).facts.title).toBe('Saint Levant');
    const dropped = await run(blank(fixture.programme.en));
    expect(dropped.disposition).toBe('accepted');
    const source = dropped.sources[0]!;
    expect(source.observations).toHaveLength(11);
    expect(row(source, missing.id)).toBeUndefined();
    expect(source.diagnostics.filter((d) => d.code === 'row-dropped-missing-title')).toEqual([
      expect.objectContaining({
        code: 'row-dropped-missing-title',
        evidence: [expect.objectContaining({ captureHash: hash(de), locator: 'row:1' })],
      }),
    ]);
    expect(source.diagnostics).toContainEqual(
      expect.objectContaining({
        code: 'dropped-row-status-notice',
        message: missing.relocation,
        evidence: expect.arrayContaining([expect.objectContaining({ captureHash: hash(de) })]),
      }),
    );
  });

  it('uses twelve native identities and original labelled clocks without fetching calendars or biographies', async () => {
    const { outcome, requested, budgets } = await collect();
    expect(outcome.status).toBe('success');
    expect(requested).toEqual([DE, EN]);
    expect(budgets[0]).toBe(budgets[1]);
    expect(outcome.observations).toHaveLength(12);
    for (const expected of fixture.expected) {
      const o = row(outcome, expected.nativeId);
      expect(SourceOccurrenceSchema.safeParse(o).success).toBe(true);
      expect(o.facts.title).toBe(expected.title);
      expect(o.facts.schedule).toMatchObject({
        show: { localDate: expected.date, localTime: expected.show },
        doors: { localTime: expected.doors },
        end: null,
      });
      expect(o.facts.locationIds).toEqual([LOCATION]);
      expect(o.eventUrl).toBe(DE + '#event_' + expected.nativeId);
      expect(o.detailUrl).toBeNull();
      expect(o.identity.keyStrength).toBe('native_performance_id');
    }
  });
  it('keeps the genuine 2030 show and repeated same-title performances distinct', async () => {
    const { outcome } = await collect();
    expect(row(outcome, '9687').facts.schedule.show?.localDate).toBe('2030-12-28');
    expect(row(outcome, '9690').id).not.toBe(row(outcome, '9691').id);
  });
  it('keeps old notices and separate replacements without invented replacement IDs', async () => {
    const { outcome } = await collect();
    for (const id of ['9683', '7314']) {
      const o = row(outcome, id);
      expect(o.facts).toMatchObject({
        kind: 'notice',
        lifecycle: 'rescheduled',
        availability: 'unknown',
      });
      expect(o.facts.notices[0]).toMatchObject({
        kind: 'reschedule',
        replacementOccurrenceId: null,
        priorSchedule: { show: { localDate: o.facts.schedule.show?.localDate } },
      });
    }
    for (const id of ['9794', '9795']) {
      expect(row(outcome, id).facts).toMatchObject({ kind: 'performance', lifecycle: 'unknown' });
      expect(row(outcome, id).facts.notices.some((n) => n.kind === 'other')).toBe(true);
    }
  });
  it('normalizes mixed-language sold-out labels independently from lifecycle', async () => {
    const { outcome } = await collect();
    expect(outcome.observations.some((o) => o.facts.availability === 'sold_out')).toBe(true);
    for (const o of outcome.observations.filter((o) => o.facts.availability === 'sold_out'))
      expect(o.facts.lifecycle).toBe('unknown');
  });
  it('retains both literal versions of an unknown badge without changing the schedule', async () => {
    const badges = JSON.parse(
      readFileSync(
        new URL('./fixtures/columbiahalle-audit/unknown-badge.json', import.meta.url),
        'utf8',
      ),
    ) as { de: string; en: string };
    const { outcome } = await collect({
      mutate: (g) => {
        g.set(DE, g.get(DE)!.replace(/\bAusverkauft\b/g, badges.de));
        g.set(EN, g.get(EN)!.replace(/\bSold out\b/g, badges.en));
      },
    });
    expect(outcome.status).toBe('success');
    expect(row(outcome, '9755').facts).toMatchObject({
      lifecycle: 'unknown',
      availability: 'unknown',
      schedule: { show: { localDate: '2026-11-18', localTime: '20:00' } },
      notices: [
        { kind: 'other', text: 'Einlasshinweise folgen' },
        { kind: 'other', text: 'Entry information to follow' },
      ],
    });
    expect(
      outcome.diagnostics
        .filter((d) => d.code === 'unrecognized-status-notice')
        .flatMap((d) => d.evidence),
    ).toEqual([
      expect.objectContaining({ url: DE, locator: '#event_9755 .stoerer' }),
      expect.objectContaining({ url: EN, locator: '#event_9755 .stoerer' }),
    ]);
  });
  it('replays stable identities and semantic hashes', async () => {
    const a = await collect(),
      b = await collect({ previous: a.outcome });
    expect(b.outcome.status).toBe('success');
    expect(a.outcome.observations.map((o) => [o.id, o.identity, o.payloadHash])).toEqual(
      b.outcome.observations.map((o) => [o.id, o.identity, o.payloadHash]),
    );
  });
  it('proves a bounded empty result after both complete roots without a fixed forward horizon', async () => {
    const r = await collect({ scope: { kind: 'date-bounded', from: '2031-01-01', to: null } });
    expect(r.outcome.status).toBe('success');
    expect(r.outcome.observations).toEqual([]);
    expect(r.requested).toEqual([DE, EN]);
    expect(r.outcome.partitions[0]!.emptyEvidence.length).toBeGreaterThan(0);
  });
  it('does not require old reschedule pages outside the upcoming scope', async () => {
    const r = await collect({ scope: { kind: 'date-bounded', from: '2027-01-01', to: null } });
    expect(r.outcome.status).toBe('success');
    expect(
      r.outcome.observations.every((o) => o.facts.schedule.show!.localDate >= '2027-01-01'),
    ).toBe(true);
  });
  it('preserves genuinely absent clocks and Berlin DST uncertainty', async () => {
    const r = await collect({
      mutate: (g) => {
        for (const [u, b] of g)
          g.set(
            u,
            b.replace(/(<div[^>]*class="[^"]*\bzeit\b[^"]*"[^>]*>)[\s\S]*?(<\/div>)/g, '$1$2'),
          );
      },
    });
    expect(r.outcome.status).toBe('success');
    expect(row(r.outcome, '9766').facts.schedule).toMatchObject({
      show: { localTime: null, resolution: 'date_only' },
      doors: null,
      end: null,
    });
    expect(berlinTime('2027-03-28', '02:30', 'gap').resolution).toBe('nonexistent');
    expect(berlinTime('2027-10-31', '02:30', 'overlap').resolution).toBe('ambiguous');
  });
  it('unions an English-only performance and uses its actual official anchor', async () => {
    const r = await collect({
      mutate: (g) => {
        const doc = parseDocument(g.get(DE)!);
        const n = findAll((n) => 'attribs' in n && n.attribs.id === 'event_9766', doc.children)[0]!;
        const parent = n.parent!;
        parent.parent!.children = parent.parent!.children.filter((x) => x !== parent);
        g.set(DE, getOuterHTML(doc));
      },
    });
    expect(r.outcome.status).toBe('success');
    expect(r.outcome.observations).toHaveLength(12);
    expect(row(r.outcome, '9766').eventUrl).toBe(EN + '#event_9766');
  });
});
describe('Columbiahalle controlled incomplete boundaries', () => {
  it.each([
    ['shell', '<div class="mod_eventlist block">', '<div class="changed">'],
    ['unknown row', 'eventlist_event', 'unknown_row'],
    ['weekday', 'Monday', 'Tuesday'],
    ['calendar', 'veranstaltung/saint-levant.html', 'calendar/saint-levant.html'],
    ['identity', 'event_9766', 'event_changed'],
    ['new status', 'sold out', 'VIP sale'],
    ['contradictory title', 'Saint Levant', 'OTHER ARTIST'],
  ])('rejects %s without guessing', async (_name, from, to) => {
    expect(fixture.programme.en.toLowerCase()).toContain(from!.toLowerCase());
    const r = await collect({
      mutate: (g) => g.set(EN, g.get(EN)!.replace(new RegExp(from!, 'i'), to!)),
    });
    expect(r.outcome.status).not.toBe('success');
    expect(r.outcome.scopeComplete).toBe(false);
  });
  it('rejects an unexplained empty programme and unknown continuation', async () => {
    for (const body of [
      '<div class="mod_eventlist block"></div>',
      fixture.programme.en + '<a rel="next" href="?page=2">More</a>',
    ]) {
      const r = await collect({ mutate: (g) => g.set(EN, body) });
      expect(r.outcome.status).not.toBe('success');
    }
  });
  it('retains candidates but withholds promotion after a late required language failure', async () => {
    const r = await collect({ fail: EN });
    expect(r.outcome.status).not.toBe('success');
    expect(r.outcome.scopeComplete).toBe(false);
    expect(r.outcome.observations).toHaveLength(12);
    expect(r.outcome.partitions.every((p) => !p.complete)).toBe(true);
  });
  it('does not treat a source request cap as termination', async () => {
    const r = await collect({ cap: 1 });
    expect(r.outcome.scopeComplete).toBe(false);
    expect(r.outcome.partitions[0]!.termination).toBe('request-cap');
  });
  it('warns on matched show and doors clock loss in bounded repeat collection', async () => {
    const scope: CollectionScope = { kind: 'date-bounded', from: '2026-11-16', to: '2026-11-16' },
      a = await collect({ scope });
    const b = await collect({
      scope,
      previous: a.outcome,
      mutate: (g) => {
        for (const [u, s] of g)
          g.set(
            u,
            s.replace(/(<div[^>]*class="[^"]*\bzeit\b[^"]*"[^>]*>)[\s\S]*?(<\/div>)/g, '$1$2'),
          );
      },
    });
    expect(b.outcome.status).toBe('success');
    expect(b.outcome.diagnostics.some((d) => d.code === 'optional-field-loss')).toBe(true);
  });
});

describe('Columbiahalle original complete-programme header repair', () => {
  it('retains ordinary selected support/credit as labels, without inventing a change', async () => {
    const { outcome } = await collect();
    const o = row(outcome, '9758');
    expect(
      o.facts.sourceLabels.some(
        (l) => l.field === 'header_note' && l.value.includes('Francesco Wilking'),
      ),
    ).toBe(true);
    expect(o.facts.notices).toEqual([]);
    expect(o.facts.lifecycle).toBe('unknown');
  });
  it('preserves the actual 1986zig replacement date and unknown prior clocks', async () => {
    const { outcome } = await collect();
    const o = row(outcome, '9774');
    expect(o.facts.schedule.show?.localDate).toBe('2027-04-22');
    expect(o.facts.kind).toBe('performance');
    expect(o.facts.notices[0]).toMatchObject({
      kind: 'reschedule',
      priorSchedule: {
        show: { localDate: '2026-10-04', localTime: null, instant: null, resolution: 'date_only' },
        doors: null,
        end: null,
      },
      replacementOccurrenceId: null,
    });
  });
  it('keeps the current RIN venue/date and both explicit changes without inventing a prior location ID', async () => {
    const { outcome } = await collect();
    const o = row(outcome, '9792');
    expect(o.facts.locationIds).toEqual([LOCATION]);
    expect(o.facts.schedule.show?.localDate).toBe('2027-05-21');
    expect(o.facts.notices.map((n) => n.kind)).toEqual(['reschedule', 'relocation']);
    expect(o.facts.notices[0]).toMatchObject({
      priorSchedule: { show: { localDate: '2026-11-27', localTime: null } },
      priorLocationIds: [],
      replacementOccurrenceId: null,
    });
    expect(o.facts.notices[1]!.text).toContain('Max-Schmeling-Halle in die Columbiahalle');
    expect(o.facts.notices[1]!.priorLocationIds).toEqual([]);
  });
  it.each([
    ['contradictory target', '22.04.27 verschoben', '23.04.27 verschoben'],
    [
      'wrong current destination',
      'in die Columbiahalle verlegt',
      'in die Columbia Theater verlegt',
    ],
    [
      'unsupported header cancellation',
      'Francesco Wilking, Dilla',
      'Das Konzert wurde abgesagt. Francesco Wilking, Dilla',
    ],
  ])('rejects %s from selected original header', async (_name, from, to) => {
    const r = await collect({
      mutate: (g) => {
        for (const [u, b] of g) {
          expect(b).toContain(from);
          g.set(u, b.replace(from, to));
        }
      },
    });
    expect(r.outcome.status).not.toBe('success');
    expect(r.outcome.scopeComplete).toBe(false);
  });
});

describe('Columbiahalle explicit relocation notices', () => {
  const pages = JSON.parse(
    readFileSync(
      new URL('./fixtures/columbiahalle-audit/relocation.json', import.meta.url),
      'utf8',
    ),
  ) as {
    de: string;
    en: string;
    unrecognised: string;
    bhz: { de: string; en: string; notice: string };
  };
  const german =
    'Das Konzert wurde vom Huxleys in die Columbiahalle verlegt! Alle bisher erworbenen Tickets behalten ihre Gültigkeit.';
  const english =
    'The concert has been moved from Huxleys to Columbiahalle! All previously purchased tickets remain valid.';
  const withoutNotice = (body: string) => body.replace(/<p class='teaser'>[^<]+<\/p>/, '');

  it.each([
    ['German only', pages.de, withoutNotice(pages.en), german],
    ['both languages', pages.de, pages.en, german],
    ['English only', withoutNotice(pages.de), pages.en, english],
  ])('closes both complete programme roots with a notice in %s', async (_label, de, en, text) => {
    const { outcome, requested } = await collect({
      mutate: (g) => {
        g.set(DE, de);
        g.set(EN, en);
      },
    });
    expect(outcome.diagnostics.map((d) => d.code)).toEqual([]);
    expect(outcome.status).toBe('success');
    expect(outcome.scopeComplete).toBe(true);
    expect(outcome.partitions[0]!.termination).toBe('source-end');
    expect(requested).toEqual([DE, EN]);
    expect(outcome.observations.map((o) => o.identity.nativePerformanceId)).toEqual(['9802']);
    const { facts } = row(outcome, '9802');
    expect(facts).toMatchObject({
      kind: 'performance',
      title: 'Die Orsons',
      lifecycle: 'unknown',
      locationIds: [LOCATION],
      schedule: {
        show: { localDate: '2027-11-25', localTime: '20:00' },
        doors: { localTime: '19:00' },
      },
    });
    expect(facts.notices).toMatchObject([
      {
        kind: 'relocation',
        text,
        priorSchedule: null,
        priorLocationIds: [],
        replacementOccurrenceId: null,
      },
    ]);
  });

  it('does not let a recognised German notice mask an unrecognised English change', async () => {
    const { outcome } = await collect({
      mutate: (g) => {
        g.set(DE, pages.de);
        g.set(EN, pages.en.replace(english, pages.unrecognised));
      },
    });
    expect(
      outcome.diagnostics.find((d) => d.code === 'unsupported-selected-change-notice')?.evidence,
    ).toMatchObject([{ url: EN }]);
    expect(outcome.status).not.toBe('success');
    expect(outcome.scopeComplete).toBe(false);
  });

  it.each([
    ['same move', pages.bhz.notice, null],
    ['different previous venue', english, 'language-performance-conflict'],
    [
      'unresolved destination',
      pages.bhz.notice.replace('in die Columbiahalle', 'in eine andere Halle'),
      'unsupported-selected-change-notice',
    ],
  ])(
    'handles the recorded BHZ notice with %s on the English programme',
    async (_, notice, code) => {
      const { outcome, requested } = await collect({
        mutate: (g) => {
          g.set(DE, pages.bhz.de.replace('{{notice}}', pages.bhz.notice));
          g.set(EN, pages.bhz.en.replace('{{notice}}', notice));
        },
      });
      expect(requested).toEqual([DE, EN]);
      if (code) {
        expect(outcome.diagnostics).toContainEqual(
          expect.objectContaining({ code, evidence: [expect.objectContaining({ url: EN })] }),
        );
        expect(outcome.status).not.toBe('success');
        expect(outcome.scopeComplete).toBe(false);
        return;
      }
      expect(outcome.status).toBe('success');
      expect(outcome.scopeComplete).toBe(true);
      expect(outcome.observations).toHaveLength(1);
      expect(row(outcome, '9833').facts).toMatchObject({
        kind: 'performance',
        title: 'BHZ',
        lifecycle: 'unknown',
        locationIds: [LOCATION],
        schedule: {
          show: { localDate: '2027-03-25', localTime: '20:00' },
          doors: { localTime: '18:30' },
        },
        notices: [
          {
            kind: 'relocation',
            text: pages.bhz.notice,
            priorSchedule: null,
            priorLocationIds: [],
            replacementOccurrenceId: null,
            evidence: expect.arrayContaining([
              expect.objectContaining({ url: DE }),
              expect.objectContaining({ url: EN }),
            ]),
          },
        ],
      });
    },
  );
});
