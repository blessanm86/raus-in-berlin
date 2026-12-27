import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { describe, it, expect } from 'vitest';
import { RunIdSchema, type EvidenceRef, type SourceOccurrence } from '@raus-in-berlin/events';
import {
  parseProgramme,
  normalize,
  civilTime,
  pageNumber,
} from '../src/venues/privatclub/normalize.js';
import {
  createPrivatclubParser,
  collectPrivatclubSource,
  privatclubAdapter,
} from '../src/venues/privatclub/adapter.js';
import { HOME, SOURCE, privatclubRegistry } from '../src/venues/privatclub/definition.js';
import { SourceError, type SourceResult } from '../src/sources/transport.js';
const cases = JSON.parse(
  await readFile(new URL('./fixtures/privatclub/cases.json', import.meta.url), 'utf8'),
) as { id: string; header: string; detail: string; json: Record<string, unknown> }[];
const stamp = '2026-11-18T18:00:00.000Z',
  runId = RunIdSchema.parse('run:privatclub-fixture'),
  scope = { kind: 'date-bounded' as const, from: '2026-11-18', to: null };
const get = (id = '20435') => structuredClone(cases.find((c) => c.id === id)!);
const evidence = (url = HOME, run = runId): EvidenceRef => ({
  sourceId: SOURCE,
  runId: run,
  url,
  captureHash: 'a'.repeat(64),
  locator: 'controlled-original-fields',
  excerpt: null,
});
const envelope = (rows = [get()], next: string | null = null, previous: string | null = null) =>
  `<!doctype html><html><body><section class="programm">${rows.map((r) => `<div id="id_${r.id}" class="event_wrapper">${r.header}${r.detail}</div><script type="application/ld+json">${JSON.stringify([r.json])}</script>`).join('')}<section class="footer"><div class="footer_nav">${previous ? `<a href="${previous}">Vorherige Events</a>` : ''}${next ? `<a href="${next}">Nächste Events</a>` : ''}</div></section></section></body></html>`;
const bytes = (s: string) => Buffer.from(s);
const parse = (row = get()) => parseProgramme(bytes(envelope([row])), HOME, evidence()).rows[0]!;
const result = (body: string, url = HOME): SourceResult => ({
  url,
  status: 200,
  contentType: 'text/html; charset=utf-8',
  body: bytes(body),
  attempts: 1,
  capture: {
    sha256: createHash('sha256').update(body).digest('hex'),
    bodyPath: '/controlled/original-field-projection',
    provenancePath: '/controlled/synthetic-envelope',
  },
});

describe('Privatclub original-field projections in synthetic inventory envelopes', () => {
  it('keeps ordinary title, native performance, literal labels and labelled clocks', () => {
    const o = normalize(parse(), stamp);
    expect(o.identity.nativePerformanceId).toBe('20435');
    expect(o.facts.title).toBe('NICO GOMEZ');
    expect(o.facts.schedule.show?.localTime).toBe('20:00');
    expect(o.facts.schedule.doors?.localTime).toBe('19:00');
    expect(o.facts.sourceLabels).toEqual([
      { field: 'event_type', value: 'Konzert' },
      { field: 'genre', value: 'R&B, Pop, Soul, Electronica' },
    ]);
    expect(o.facts.lifecycle).toBe('unknown');
    expect(o.facts.availability).toBe('unknown');
  });
  it('preserves Party type and unknown doors despite generic MusicEvent/doorTime defaults', () => {
    const r = parse(get('21518'));
    expect(r.type).toBe('Party');
    expect(r.show).toBe('23:00');
    expect(r.doors).toBeNull();
  });
  it('preserves Songslam and same-title performances as distinct post identities', () => {
    const a = normalize(parse(get('21769')), stamp),
      b = normalize(parse(get('21917')), stamp);
    expect(a.facts.sourceLabels[0]).toEqual({ field: 'event_type', value: 'Songslam' });
    expect(a.facts.title).toBe(b.facts.title);
    expect(a.id).not.toBe(b.id);
    expect(a.identity.nativePerformanceId).toBe('21769');
    expect(b.identity.nativePerformanceId).toBe('21917');
  });
  it('keeps cancellation clock authority explicit when active schedule block is omitted', () => {
    const r = parse(get('21060'));
    expect(r.title).toBe('CassMae');
    expect(r.show).toBe('20:00');
    expect(r.doors).toBe('19:00');
    expect(r.lifecycle).toBe('cancelled');
    expect(r.notices[0]?.kind).toBe('cancellation');
    expect(r.notices[0]?.text).toContain('Tickets können dort');
  });
  it('keeps sold-out availability independent from unknown lifecycle', () => {
    const r = parse(get('21425'));
    expect(r.availability).toBe('sold_out');
    expect(r.lifecycle).toBe('unknown');
  });
  it.each([
    ['20522', '2026-03-08', '2027-04-08'],
    ['20800', '2026-10-17', '2027-04-18'],
    ['20652', '2026-06-02', '2027-06-01'],
  ])('retains selected current/prior reschedule facts for %s', (id, prior, current) => {
    const r = parse(get(id));
    expect(r.lifecycle).toBe('rescheduled');
    expect(r.date).toBe(current);
    expect(r.notices[0]?.kind).toBe('reschedule');
    expect(r.notices[0]?.priorSchedule?.show?.localDate).toBe(prior);
    expect(r.notices[0]?.replacementOccurrenceId).toBeNull();
  });
  it('retains VIP17:15 note without replacing general18:15 doors', () => {
    const r = parse(get('21332'));
    expect(r.doors).toBe('18:15');
    expect(r.notices[0]?.text).toBe('VIP-Einlass ab 17:15 Uhr');
    expect(r.notices[0]?.kind).toBe('other');
  });
  it('retains literal ticket-ordering office note without fetching or inferring availability', () => {
    const r = parse(get('21831'));
    expect(r.notices[0]?.text).toContain('Ticketbestellungen per Mail');
    expect(r.availability).toBe('unknown');
  });
  const { notice: history } = JSON.parse(
    readFileSync(new URL('./fixtures/privatclub/ticket-history.json', import.meta.url), 'utf8'),
  ) as { notice: string };
  const ticketHistory = (german: string, english: string) =>
    history.replace('08.11.2026', german).replace('8 November 2026', english);
  it('keeps tickets from an older cancellation valid without changing the selected show', () => {
    const row = get();
    const text = history;
    row.detail += `<div class="officetext">${text}</div>`;
    expect(normalize(parse(row), stamp).facts).toMatchObject({
      lifecycle: 'unknown',
      schedule: { show: { localDate: '2026-11-18', localTime: '20:00' } },
      notices: [{ kind: 'other', text, priorSchedule: null, replacementOccurrenceId: null }],
    });
  });
  it.each([
    ticketHistory('18.11.2026', '18 November 2026'),
    ticketHistory('08.11.2026', '9 November 2026'),
    ticketHistory('31.10.2027', '31 October 2027'),
    `${history} Dieses Konzert wurde abgesagt.`,
  ])('rejects ambiguous ticket history: %s', (text) => {
    const row = get();
    row.detail += `<div class="officetext">${text}</div>`;
    expect(() => parse(row)).toThrow('unsupported-change-notice');
  });
  it('omits only recognized expiring checkout format without changing native identity', () => {
    const r = parse(get('21520'));
    expect(r.omittedSignedTickets).toBe(1);
    expect(r.ticketUrls.some((u) => u.includes('signature'))).toBe(false);
    expect(normalize(r, stamp).identity.nativePerformanceId).toBe('21520');
  });
  it.each([
    'https://user:secret@example.test/ticket',
    'javascript:alert(1)',
    'https://other.test/ticket?signature=abc',
    'https://emergenza.live:8443/checkout/CONTROLLED?expires=123&signature=abc123',
    'https://emergenza.live/checkout/CONTROLLED?expires=123&signature=abc123#token',
    'https://emergenza.live/checkout/CONTROLLED?expires=123&signature=abc123&signature=def',
  ])('omits unsafe or unrecognized optional ticket URL %s', (url) => {
    const r = get('21520');
    r.detail = r.detail
      .replace('https://emergenza.live/checkout/CONTROLLED?expires=123&amp;signature=abc123', url)
      .replace('https://emergenza.live/checkout/CONTROLLED?expires=123&signature=abc123', url);
    const clean = parse(r);
    expect(clean.ticketUrls).not.toContain(url);
    expect(clean.warnings).toContainEqual(expect.objectContaining({ code: 'unusable-ticket-url' }));
  });
  it('does not treat biography or hidden status as selected occurrence authority', () => {
    const r = get();
    r.detail +=
      '<div class="content_1">Their sold-out tour was canceled in1999</div><div hidden class="officetext">Verlegt nach Unknown</div>';
    const row = parse(r);
    expect(row.lifecycle).toBe('unknown');
    expect(row.availability).toBe('unknown');
    expect(row.notices).toEqual([]);
  });
  it('allows absent optional genre/subtitle/type without inventing labels or detail discovery', () => {
    const r = get();
    r.header = r.header
      .replace(/<div class="typ typdesktop">[\s\S]*?<\/div>/, '')
      .replace(/<div class="event_typ">[\s\S]*?<\/div>/, '')
      .replace(/<span class="untertitel">[\s\S]*?<\/span>/, '');
    const row = parse(r);
    expect(row.genre).toBeNull();
    expect(row.type).toBeNull();
    expect(row.subtitle).toBeNull();
    expect(normalize(row, stamp).facts.sourceLabels).toEqual([]);
  });
  it.each([
    [
      'description date',
      (r: ReturnType<typeof get>) => {
        r.json.description = String(r.json.description).replace('18. November', '25. November');
      },
      'selected-description-date-conflict',
    ],
    [
      'timezone',
      (r: ReturnType<typeof get>) => {
        r.json.startDate = '2026-11-18T20:00Z';
      },
      'unsupported-selected-civil-start',
    ],
    [
      'title',
      (r: ReturnType<typeof get>) => {
        r.json.name = 'Different artist';
      },
      'selected-title-json-conflict',
    ],
    [
      'weekday',
      (r: ReturnType<typeof get>) => {
        r.header = r.header.replace('Mi. 18.', 'Do. 18.');
      },
      'selected-visible-date-conflict',
    ],
    [
      'status',
      (r: ReturnType<typeof get>) => {
        r.header = r.header.replace('</a>', '<div class="label">Verlegt</div></a>');
      },
      'unknown-selected-status',
    ],
    [
      'change',
      (r: ReturnType<typeof get>) => {
        r.detail += '<div class="officetext">Verlegt ins Unbekannt</div>';
      },
      'unsupported-change-notice',
    ],
    [
      'cancel title',
      (r: ReturnType<typeof get>) => {
        r.json.name = 'CassMae';
      },
      'selected-title-json-conflict',
    ],
  ] as const)('rejects contradictory %s', (name, mutate, code) => {
    const r = get(name === 'cancel title' ? '21060' : '20435');
    mutate(r);
    expect(() => parse(r)).toThrow(code);
  });
  it('rejects contradictory trailing change or cancellation plus reschedule', () => {
    const a = get('20522');
    a.detail = a.detail.replace('verschoben.', 'verschoben. Verlegt ins Unbekannt.');
    expect(() => parse(a)).toThrow('unsupported-change-notice');
    const b = get('21060');
    b.detail += get('20522').detail.match(
      /<div class="tk-proxima-nova officetext">[\s\S]*?<\/div>/,
    )![0];
    expect(() => parse(b)).toThrow('contradictory-change-status');
  });
  it('rejects missing/orphan JSON, native duplicate, unexplained empty and truncated document', () => {
    const good = envelope();
    expect(() =>
      parseProgramme(bytes(good.replace(/<script[\s\S]*?<\/script>/, '')), HOME, evidence()),
    ).toThrow('programme-card-json-closure');
    expect(() => parseProgramme(bytes(envelope([get(), get()])), HOME, evidence())).toThrow(
      'duplicate-event-json',
    );
    expect(() => parseProgramme(bytes(envelope([])), HOME, evidence())).toThrow(
      'programme-card-json-closure',
    );
    expect(() => parseProgramme(bytes(good.replace('</html>', '')), HOME, evidence())).toThrow(
      'incomplete-programme-document',
    );
  });
  it('does not treat a full100-card page with a lost next link as terminal', () => {
    const rows = Array.from({ length: 100 }, (_, i) => {
      const r = get(),
        url = HOME + `event/controlled-${i}/`;
      r.id = String(30000 + i);
      r.header = r.header.replace(String(r.json.url), url);
      r.json.url = url;
      return r;
    });
    expect(() => parseProgramme(bytes(envelope(rows)), HOME, evidence())).toThrow(
      'full-terminal-page-unproven',
    );
    expect(
      parseProgramme(bytes(envelope(rows, HOME + 'events/2/')), HOME, evidence()).rows,
    ).toHaveLength(100);
  });
  it('supports canonical page9→10 without a single-digit pagination cutoff', () => {
    expect(pageNumber(HOME + 'events/10/')).toBe(10);
    const r = parseProgramme(
      bytes(envelope([get()], HOME + 'events/10/', HOME + 'events/8/')),
      HOME + 'events/9/',
      evidence(),
    );
    expect(r.next).toBe(HOME + 'events/10/');
    expect(() => pageNumber(HOME + 'events/01/')).toThrow('unsupported-programme-route');
  });
  it('rejects conflicting continuation and missing predecessor instead of guessing terminal closure', () => {
    expect(() =>
      parseProgramme(bytes(envelope([get()], HOME + 'events/3/')), HOME, evidence()),
    ).toThrow('invalid-next-programme-page');
    expect(() => parseProgramme(bytes(envelope([get()])), HOME + 'events/2/', evidence())).toThrow(
      'missing-programme-predecessor',
    );
    expect(() =>
      parseProgramme(
        bytes(
          envelope().replace(
            '</body>',
            '<a href="/events/3/">Hidden alternate programme</a></body>',
          ),
        ),
        HOME,
        evidence(),
      ),
    ).toThrow('unsupported-programme-continuation');
  });
  it('requires a real predecessor href rather than resolving a missing href to root', () => {
    const html = envelope([get()], null, HOME).replace(
      `<a href="${HOME}">Vorherige Events</a>`,
      '<a>Vorherige Events</a>',
    );
    expect(() => parseProgramme(bytes(html), HOME + 'events/2/', evidence())).toThrow(
      'missing-official-url',
    );
  });
  it('preserves date-only, gap/overlap uncertainty and rejects invalid civil dates', () => {
    expect(civilTime('2027-03-28', '02:30', 'literal').resolution).toBe('nonexistent');
    expect(civilTime('2027-10-31', '02:30', 'literal').resolution).toBe('ambiguous');
    expect(civilTime('2027-01-01', null, 'literal').instant).toBeNull();
    expect(() => civilTime('2027-02-29', '20:00', 'literal')).toThrow('invalid-civil-date');
  });
  it('keeps IDs/payloads stable under new evidence but changes fingerprints for real selected notes', () => {
    const a = parse(get('20522')),
      b = structuredClone(a);
    b.evidence = {
      ...b.evidence,
      runId: RunIdSchema.parse('run:other'),
      captureHash: 'b'.repeat(64),
    };
    b.notices = b.notices.map((n) => ({ ...n, evidence: [b.evidence] }));
    const first = normalize(a, stamp),
      second = normalize(b, stamp);
    expect(second.id).toBe(first.id);
    expect(second.payloadHash).toBe(first.payloadHash);
    b.notices[0]!.text += ' Changed literal source note';
    expect(normalize(b, stamp).payloadHash).not.toBe(first.payloadHash);
  });
});

describe('Privatclub whole-programme coverage', () => {
  it.each(['title', 'date', 'url'])(
    'isolates a missing %s after closing the inventory',
    async (gap) => {
      const { row, title, otherRows, conflictingClock } = JSON.parse(
        await readFile(
          new URL('./fixtures/privatclub/missing-title.json', import.meta.url),
          'utf8',
        ),
      ) as { row: string; title: string; otherRows: string[]; conflictingClock: string };
      const target = get(row);
      const control = envelope([target, ...otherRows.map(get)]);
      if (gap === 'title') {
        target.header = target.header.replace(`>${title}<`, '><');
        target.json.name = '';
      } else if (gap === 'date') {
        delete target.json.startDate;
        delete target.json.description;
      } else {
        target.header = target.header.replace(/href="[^"]+"/, '');
        delete target.json.url;
        target.json.startDate = conflictingClock;
      }
      const damaged = envelope([target, ...otherRows.map(get)]);
      const collect = (html: string) =>
        privatclubAdapter.collect(
          { runId, scope },
          {
            clock: () => stamp,
            transport: { get: async (url) => result(html, url) },
          },
        );
      const good = await collect(control);
      expect(good.disposition).toBe('accepted');
      expect(good.sources[0]!.observations.map((o) => o.identity.nativePerformanceId)).toEqual([
        row,
        ...otherRows,
      ]);
      const dropped = await collect(damaged);
      expect(dropped.disposition).toBe('accepted');
      if (gap === 'url') {
        expect(
          dropped.sources[0]!.observations.find((o) => o.identity.nativePerformanceId === row),
        ).toMatchObject({
          eventUrl: HOME,
          facts: {
            schedule: {
              show: { localDate: '2026-11-18', localTime: null },
              doors: { localTime: '19:00' },
            },
          },
        });
        expect(dropped.sources[0]!.diagnostics.map((d) => d.code)).toEqual(
          expect.arrayContaining(['programme-url-fallback', 'unusable-show-time']),
        );
        return;
      }
      expect(dropped.sources[0]!.observations.map((o) => o.identity.nativePerformanceId)).toEqual(
        otherRows,
      );
      expect(
        dropped.sources[0]!.diagnostics.filter((d) => d.code.startsWith('row-dropped-')),
      ).toEqual([
        expect.objectContaining({
          code: `row-dropped-missing-${gap}`,
          evidence: [
            expect.objectContaining({
              captureHash: result(damaged).capture.sha256,
              locator: 'row:1',
            }),
          ],
        }),
      ]);
    },
  );
  it('closes sequential pages and filters bounded scope only after complete discovery', () => {
    const p = createPrivatclubParser(privatclubRegistry.sources[0]!, runId, stamp, scope);
    const first = p.parse(result(envelope([get()], HOME + 'events/2/')));
    expect(first.observations).toEqual([]);
    expect(first.links).toEqual([{ url: HOME + 'events/2/', kind: 'page' }]);
    const last = p.parse(result(envelope([get('20652')], null, HOME), HOME + 'events/2/'));
    expect(last.observations.map((o) => o.identity.nativePerformanceId)).toEqual([
      '20435',
      '20652',
    ]);
    expect(last.scopeProven).toBe(true);
    expect(p.closure()).toBe(true);
  });
  it('passes actual shared-runtime provenance gates for delayed two-page observations', async () => {
    const graph = new Map([
      [HOME, envelope([get()], HOME + 'events/2/')],
      [HOME + 'events/2/', envelope([get('20652')], null, HOME)],
    ]);
    const o = await collectPrivatclubSource({ runId, scope }, privatclubRegistry.sources[0]!, {
      clock: () => stamp,
      transport: {
        get: async (url, _signal, budget, representation) => {
          expect(representation).toBe('html');
          if (budget) budget.remainingRequests--;
          return result(graph.get(url)!, url);
        },
      },
    });
    expect(o.status).toBe('success');
    expect(o.scopeComplete).toBe(true);
    expect(o.observations.map((v) => v.identity.nativePerformanceId)).toEqual(['20435', '20652']);
    expect(o.observations[0]!.evidence.map((e) => e.url)).toContain(HOME + 'events/2/');
    expect(
      o.observations[0]!.evidence.some(
        (e) => e.url === HOME && e.locator === '#id_20435:selected-header-schedule-json-office',
      ),
    ).toBe(true);
    expect(o.observations[1]!.facts.notices[0]!.evidence[0]!.locator).toBe(
      '#id_20652:selected-header-schedule-json-office',
    );
  });
  it('withholds promotion on late failure and keeps diagnostic prefix candidates', async () => {
    let calls = 0;
    const source = privatclubRegistry.sources[0]!;
    const services = {
      clock: () => stamp,
      transport: {
        get: async () => {
          calls++;
          if (calls === 2) throw new SourceError('http', 'Controlled failure', 503);
          return result(envelope([get()], HOME + 'events/2/'));
        },
      },
    };
    const o = await collectPrivatclubSource({ runId, scope }, source, services);
    expect(calls).toBe(2);
    expect(o.scopeComplete).toBe(false);
    expect(o.status).not.toBe('success');
    expect(o.observations.map((v) => v.identity.nativePerformanceId)).toEqual(['20435']);
    expect(o.diagnostics.some((d) => d.code === 'programme-page-closure-incomplete')).toBe(true);
  });
});
