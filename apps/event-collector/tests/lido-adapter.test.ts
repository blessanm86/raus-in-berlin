import { createHash } from 'node:crypto';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { describe, it, expect } from 'vitest';
import {
  type SourceOutcome,
  type CollectionScope,
  PublicSnapshotSchema,
  RunIdSchema,
} from '@raus-in-berlin/events';
import { collectLidoSource, lidoAdapter, createLidoParser } from '../src/venues/lido/adapter.js';
import { lidoRegistry, HOME, LOCATION, OFFSITE, SOURCE } from '../src/venues/lido/definition.js';
import { parseCard, normalize, berlinTime } from '../src/venues/lido/normalize.js';
import { eventimPerformance, document, one, cls } from '../src/venues/lido/html.js';
import { SourceError } from '../src/sources/transport.js';
import { collect } from '../src/collector/collect.js';
import { exportPublicSnapshot } from '../src/snapshot/export.js';
import { fixture, graph, removeCard, TODAY, ALEX, ALEX2 } from './lido-fixture.js';
import { german, germanGraph, CASSIA } from './lido-german-fixture.js';
import { legacyDetailReplay } from './legacy-detail-replay.js';

const relocation = JSON.parse(
  await readFile(
    new URL('./fixtures/lido-audit/directional-relocation.json', import.meta.url),
    'utf8',
  ),
) as { subtitle: string; announcement: string };

legacyDetailReplay(
  new URL('./fixtures/lido-audit/detail-crawl-replay.json', import.meta.url),
  lidoAdapter,
  graph,
  (body) => body.replace('>Kasimir1441</a>', '></a>'),
);

const stamp = fixture.referenceTime,
  scope: CollectionScope = { kind: 'date-bounded', from: '2026-11-18', to: null },
  hash = (body: string) => createHash('sha256').update(body).digest('hex');
function transport(g: Map<string, string>, requested: string[], fail?: string) {
  return {
    async get(
      url: string,
      signal?: AbortSignal,
      budget?: { remainingRequests: number },
      representation?: string,
    ) {
      requested.push(url);
      expect(representation).toBe('html');
      if (signal?.aborted) throw new SourceError('aborted', 'fixture-aborted');
      if (url === fail) throw new SourceError('http', 'controlled-required-failure', 503);
      const body = g.get(url);
      if (body === undefined) throw Error('Unexpected fixture URL ' + url);
      if (budget) budget.remainingRequests--;
      return {
        url,
        status: 200,
        contentType: 'text/html',
        body: Buffer.from(body),
        attempts: 1,
        capture: {
          sha256: hash(body),
          bodyPath: '/controlled/lido/' + hash(body),
          provenancePath: '/controlled/lido/provenance',
        },
      };
    },
  };
}
let fixtureRun = 0;
async function source(
  options: {
    mutate?: (g: Map<string, string>) => void;
    fail?: string;
    cap?: number;
    previous?: SourceOutcome;
    scope?: CollectionScope;
  } = {},
) {
  const g = graph(),
    requested: string[] = [];
  options.mutate?.(g);
  const outcome = await collectLidoSource(
    { runId: RunIdSchema.parse(`run:lido-fixture-${++fixtureRun}`), scope: options.scope ?? scope },
    lidoRegistry.sources[0]!,
    {
      transport: transport(g, requested, options.fail),
      clock: () => stamp,
      ...(options.previous
        ? { previousSources: new Map([[lidoRegistry.sources[0]!.id, options.previous]]) }
        : {}),
    },
    options.cap ? { maxRequests: options.cap } : {},
  );
  return { outcome, requested };
}
const row = (o: SourceOutcome, suffix: string) =>
  o.observations.find((x) => x.eventUrl.endsWith(suffix))!;
describe('Lido selected original fields and complete subset graph', () => {
  it.each(['sorting', 'detail', 'undated'] as const)(
    'uses only proven calendar dates when one selected listing needs %s resolution',
    async (mode) => {
      const input = JSON.parse(
        await readFile(
          new URL('./fixtures/lido-audit/missing-row-title.json', import.meta.url),
          'utf8',
        ),
      ) as { retainedUrlSuffix: string; retainedPublishedDate: string };
      const target = fixture.cards.find((r) => r.url.endsWith(input.retainedUrlSuffix))!;
      const urls: string[] = [],
        g = graph();
      const withoutDate = (html: string) =>
        html.replace(/ data-realdate="[^"]+"/, '').replace(/(date__year">)\d{4}/, '$1');
      const listing =
        mode === 'sorting'
          ? target.html.replace(/(date__year">)\d{4}/, '$1')
          : withoutDate(target.html);
      for (const [url, html] of g)
        if (new URL(url).pathname === '/') g.set(url, html.replace(target.html, listing));
      const header = (mode === 'undated' ? listing : target.html)
        .replace('<article', '<header')
        .replace('</article>', '</header>');
      g.set(target.url, `<html><body>${header}<div class="event-purchase"></div></body></html>`);
      const provider = await lidoAdapter.collect(
        { runId: RunIdSchema.parse(`run:lido-date-${mode}`), scope },
        { transport: transport(g, urls), clock: () => stamp },
      );
      const out = provider.sources[0]!;
      expect(provider.disposition, JSON.stringify(out.diagnostics)).toBe('accepted');
      expect(urls.filter((u) => u === target.url)).toHaveLength(mode === 'sorting' ? 0 : 1);
      expect(out.observations).toHaveLength(mode === 'undated' ? 13 : 14);
      const kept = row(out, input.retainedUrlSuffix);
      const drops = out.diagnostics.filter((d) => d.code === 'row-dropped-missing-date');
      if (mode === 'undated') {
        expect(kept).toBeUndefined();
        expect(drops).toEqual([
          expect.objectContaining({ evidence: [expect.objectContaining({ url: HOME })] }),
        ]);
      } else {
        expect(kept?.facts.schedule.show?.localDate).toBe(input.retainedPublishedDate);
        expect(drops).toEqual([]);
      }
    },
  );
  it('drops one untitled performance after matching the closed selectors by URL', async () => {
    const missing = JSON.parse(
      await readFile(
        new URL('./fixtures/lido-audit/missing-row-title.json', import.meta.url),
        'utf8',
      ),
    );
    const calls: string[] = [],
      g = graph();
    let altered = 0;
    for (const [url, html] of g) {
      if (!html.includes(missing.originalAnchor)) continue;
      g.set(url, html.replace(missing.originalAnchor, missing.blankAnchor));
      altered++;
    }
    expect(altered).toBeGreaterThan(1);
    const result = await lidoAdapter.collect(
      { runId: RunIdSchema.parse('run:lido-missing-title'), scope },
      { transport: transport(g, calls), clock: () => stamp },
    );
    expect(result.disposition).toBe('accepted');
    const outcome = result.sources[0]!;
    expect(outcome.observations).toHaveLength(13);
    expect(row(outcome, missing.urlSuffix)).toBeUndefined();
    expect(row(outcome, missing.retainedUrlSuffix).facts.schedule.show?.localDate).toBe(
      '2026-11-28',
    );
    expect(calls).toHaveLength(11);
    const drops = outcome.diagnostics.filter((d) => d.code === 'row-dropped-missing-title');
    expect(drops).toHaveLength(1);
    expect(drops[0]!.evidence[0]).toMatchObject({
      url: HOME,
      captureHash: hash(g.get(HOME)!),
      locator: expect.stringMatching(/^row:[1-9]\d*$/),
    });
  });

  it('closes All, six actual months, open tail and only three required details', async () => {
    const r = await source();
    expect(r.outcome.status, JSON.stringify(r.outcome.diagnostics.map((d) => d.code))).toBe(
      'success',
    );
    expect(r.outcome.scopeComplete).toBe(true);
    expect(r.outcome.observations).toHaveLength(14);
    expect(r.requested).toHaveLength(11);
    expect(r.requested.filter((u) => new URL(u).pathname.startsWith('/events/')).sort()).toEqual(
      [TODAY, ALEX, ALEX2].sort(),
    );
  });
  it('uses visible dates rather than stale or invalid date slugs', async () => {
    const { outcome: o } = await source();
    expect(row(o, '0024-11-26-glaive').facts.schedule.show).toMatchObject({
      localDate: '2026-11-24',
      localTime: '20:00',
      offset: '+01:00',
    });
    expect(row(o, '2025-11-28-johnny-mahoro').facts.schedule.show?.localDate).toBe('2026-11-28');
    expect(row(o, '2026-06-30-demented-are-go-').facts.schedule.show?.localDate).toBe('2027-01-30');
  });
  it('resolves teaser doors separately from show and preserves literal party/missing-type labels', async () => {
    const { outcome: o } = await source();
    const t = row(o, '2026-11-18-kasimir1441');
    expect(fixture.details[TODAY]!.html).toContain('2026-11-18T20:00:00+00:00');
    expect(t.facts.schedule.show).toMatchObject({
      localTime: '20:00',
      instant: '2026-11-18T19:00:00.000Z',
      offset: '+01:00',
    });
    expect(t.facts.schedule.doors?.localTime).toBe('19:00');
    expect(t.detailUrl).toBe(TODAY);
    expect(
      row(o, '2026-11-21-headless-party---the-home-of-core---alternative-rock-').facts.schedule.show
        ?.localTime,
    ).toBe('23:59');
    expect(
      row(o, '2027-03-15-dea-matrona').facts.sourceLabels.some((l) => l.field === 'event_type'),
    ).toBe(false);
    expect(row(o, '2027-11-13-laura-cox').facts.schedule.show?.localDate).toBe('2027-11-13');
  });
  it('keeps availability independent and routes exact selected relocations offsite', async () => {
    const { outcome: o } = await source();
    expect(row(o, '2026-12-06-senta').facts).toMatchObject({
      availability: 'sold_out',
      lifecycle: 'unknown',
    });
    for (const [suffix, id] of [
      ['2026-12-09-oathbreaker', OFFSITE.KESSELHAUS],
      ['2027-03-05-south-arcade', OFFSITE['COLUMBIA THEATER']],
      ['2027-04-30-nichtseattle', OFFSITE['FESTSAAL KREUZBERG']],
    ]) {
      const r = row(o, suffix!);
      expect(r.facts.locationIds).toEqual([id]);
      expect(r.facts.lifecycle).toBe('unknown');
      expect(r.facts.notices[0]).toMatchObject({
        kind: 'relocation',
        priorLocationIds: [LOCATION],
        replacementOccurrenceId: null,
      });
    }
  });
  it('preserves other literal event-type labels without inventing a normalized enum', async () => {
    const r = await source({
      mutate: (g) => {
        for (const [u, b] of g)
          g.set(
            u,
            b.replaceAll(
              '<div class="event-ticket__type__label">Concert</div>',
              '<div class="event-ticket__type__label">Theatre</div>',
            ),
          );
      },
    });
    expect(r.outcome.status).toBe('success');
    expect(row(r.outcome, '2026-11-20-cassia').facts.sourceLabels).toContainEqual({
      field: 'event_type',
      value: 'Theatre',
    });
    expect(row(r.outcome, '2026-11-20-cassia').facts.kind).toBe('performance');
  });
  it('aliases independently corroborated performance URLs without ticket-derived primary keys', async () => {
    const { outcome: o } = await source();
    const a = row(o, '2027-02-14-alex-sampson-1');
    expect(a.identity).toMatchObject({
      keyStrength: 'occurrence_url',
      occurrenceKey: ALEX,
      nativePerformanceId: null,
      aliases: [ALEX2],
    });
    expect(a.facts.title).toBe('Alex Sampson');
    expect(a.ticketUrls).toHaveLength(2);
    expect(o.partitions[0]!.duplicateCount).toBeGreaterThanOrEqual(1);
  });
  it('keeps equal-title slots with different authenticated performance IDs distinct', async () => {
    const r = await source({
      mutate: (g) => g.set(ALEX2, g.get(ALEX2)!.replace('22350938', '22350939')),
    });
    expect(r.outcome.status).toBe('success');
    expect(r.outcome.observations).toHaveLength(15);
    expect(
      r.outcome.observations
        .filter((o) => o.facts.title.toLowerCase() === 'alex sampson')
        .map((o) => o.identity.occurrenceKey)
        .sort(),
    ).toEqual([ALEX, ALEX2].sort());
  });
  it('rejects a previously accepted alias split instead of creating duplicate canonical groups', async () => {
    const before = await source(),
      after = await source({
        previous: before.outcome,
        mutate: (g) => g.set(ALEX2, g.get(ALEX2)!.replace('22350938', '22350939')),
      });
    expect(after.outcome.status).not.toBe('success');
    expect(after.outcome.diagnostics.some((d) => d.code === 'accepted-alias-split-review')).toBe(
      true,
    );
  });
  it('quarantines a current merge of distinct previously accepted identities and keeps diagnostics current-run', async () => {
    const before = await source({
      mutate: (g) => g.set(ALEX2, g.get(ALEX2)!.replace('22350938', '22350939')),
    });
    expect(before.outcome.status).toBe('success');
    const after = await source({ previous: before.outcome });
    expect(after.outcome.status).not.toBe('success');
    expect(
      after.outcome.diagnostics.some((d) => d.code === 'accepted-source-identities-merge-review'),
    ).toBe(true);
    expect(
      after.outcome.diagnostics
        .flatMap((d) => d.evidence)
        .every((e) => e.runId === after.outcome.runId),
    ).toBe(true);
  });
  it('quarantines an unproved URL replacement using current competing evidence', async () => {
    const before = await source(),
      after = await source({
        previous: before.outcome,
        mutate: (g) => {
          removeCard(g, ALEX);
          for (const [u, b] of g)
            if (new URL(u).pathname === '/')
              g.set(
                u,
                b.replaceAll(
                  '/events/2027-02-14-alex-sampson-1',
                  '/events/2027-02-14-alex-sampson-new',
                ),
              );
        },
      });
    expect(after.outcome.status).not.toBe('success');
    expect(
      after.outcome.diagnostics.some((d) => d.code === 'occurrence-url-continuity-review'),
    ).toBe(true);
    expect(
      after.outcome.diagnostics
        .flatMap((d) => d.evidence)
        .every((e) => e.runId === after.outcome.runId),
    ).toBe(true);
  });
  it('preserves unknown clocks, exact midnight and DST uncertainty without a default clock', async () => {
    const r = await source({
      mutate: (g) => {
        for (const [u, b] of g)
          g.set(
            u,
            b.replaceAll(
              '<div class="event-ticket__meta__times__time"><div class="event-ticket__meta__times__time__value">20:00</div><div class="event-ticket__meta__times__time__label">Start</div></div>',
              '',
            ),
          );
      },
    });
    expect(r.outcome.status).toBe('success');
    expect(row(r.outcome, '2026-11-20-cassia').facts.schedule.show).toMatchObject({
      resolution: 'date_only',
      localTime: null,
      instant: null,
    });
    expect(berlinTime('2027-03-28', '02:30', 'gap').resolution).toBe('nonexistent');
    expect(berlinTime('2027-10-31', '02:30', 'overlap').resolution).toBe('ambiguous');
    expect(berlinTime('2026-11-18', '00:00', 'midnight').localTime).toBe('00:00');
  });
  it('proves bounded empty output without claiming archive support', async () => {
    const r = await source({ scope: { kind: 'date-bounded', from: '2030-01-01', to: null } });
    expect(r.outcome.status).toBe('success');
    expect(r.outcome.observations).toEqual([]);
    expect(r.outcome.partitions[0]!.emptyEvidence.length).toBeGreaterThan(0);
    const old = await source({ scope: { kind: 'all-published' } });
    expect(old.outcome.status).not.toBe('success');
  });
  it('keeps optional selected detail ticket loss source-healthy and URL-stable', async () => {
    const before = await source(),
      after = await source({
        previous: before.outcome,
        mutate: (g) =>
          g.set(
            TODAY,
            g.get(TODAY)!.replace(/<a class="purchase-option__button"[^>]*>[\s\S]*?<\/a>/g, ''),
          ),
      });
    expect(after.outcome.status).toBe('success');
    expect(row(after.outcome, '2026-11-18-kasimir1441').identity).toEqual(
      row(before.outcome, '2026-11-18-kasimir1441').identity,
    );
    expect(row(after.outcome, '2026-11-18-kasimir1441').ticketUrls).toEqual([]);
  });
});
describe('Lido mixed representation across required views', () => {
  it('closes mixed translated inventory/details while preserving the selected root facts and fingerprints', async () => {
    const before = await source(),
      after = await source({
        mutate: (g) => {
          for (const [url, body] of g)
            if (url !== HOME && url !== TODAY)
              g.set(
                url,
                body
                  .replaceAll('>Concert</div>', '>Konzert</div>')
                  .replaceAll('>sold out</div>', '>Ausverkauft</div>')
                  .replaceAll('>new venue</div>', '>Verlegt</div>'),
              );
        },
      });
    expect(after.outcome.status, JSON.stringify(after.outcome.diagnostics)).toBe('success');
    expect(after.outcome.scopeComplete).toBe(true);
    expect(
      after.outcome.observations.map((o) => ({
        id: o.id,
        identity: o.identity,
        payloadHash: o.payloadHash,
        facts: { ...o.facts, notices: o.facts.notices.map(({ evidence, ...n }) => n) },
      })),
    ).toEqual(
      before.outcome.observations.map((o) => ({
        id: o.id,
        identity: o.identity,
        payloadHash: o.payloadHash,
        facts: { ...o.facts, notices: o.facts.notices.map(({ evidence, ...n }) => n) },
      })),
    );
  });
  it('still withholds a real programme-type contradiction on one advertised month', async () => {
    const after = await source({
      mutate: (g) => {
        const url = HOME + '?month=11&year=2026',
          body = g.get(url)!;
        expect(body).toContain('>Concert</div>');
        g.set(url, body.replace('>Concert</div>', '>Party</div>'));
      },
    });
    expect(after.outcome.status).not.toBe('success');
    expect(after.outcome.scopeComplete).toBe(false);
    expect(
      after.outcome.diagnostics.some((d) => d.code === 'selected-inventory-field-conflict'),
    ).toBe(true);
  });
  it('accepts a notice on only the root and its later removal', async () => {
    const before = await source({
      mutate: (g) => g.set(HOME, g.get(HOME)!.replace('>sold out</div>', '>On sale again</div>')),
    });
    expect(before.outcome.scopeComplete).toBe(true);
    expect(row(before.outcome, '2026-12-06-senta').facts.notices).toMatchObject([
      { kind: 'other', text: 'On sale again' },
    ]);
    const after = await source({ previous: before.outcome });
    expect(after.outcome.status).toBe('success');
    expect(after.outcome.observations).toHaveLength(14);
    expect(row(after.outcome, '2026-12-06-senta').facts.notices).toEqual([]);
  });
});
describe('Lido same-slot relocation using a selected detail', () => {
  const slug = '2026-12-09-oathbreaker';
  const url = HOME + 'events/' + slug;
  const original = fixture.cards.find((c) => c.url === url)!.html;
  const promotional = original.replace('HOCHVERLEGT INS KESSELHAUS.', relocation.subtitle);
  const withoutBadge = promotional.replace('>new venue</div>', '></div>');
  const change =
    (announcement: string, onlyMonth: boolean, wrongTitle = false) =>
    (g: Map<string, string>) => {
      for (const [key, body] of g)
        g.set(key, body.replace(original, onlyMonth && key === HOME ? withoutBadge : promotional));
      const header = (onlyMonth ? withoutBadge : promotional)
        .replace('<article ', '<header ')
        .replace('</article>', '</header>')
        .replace(/>OATHBREAKER<\/a>/i, wrongTitle ? '>Other artist</a>' : '$&');
      g.set(
        url,
        `<html><body>${header}<div class="event-description__text">${announcement}</div><div class="event-purchase"></div></body></html>`,
      );
    };
  it.each([false, true])(
    'resolves the destination even with month-only badge: %s',
    async (onlyMonth) => {
      const r = await source({ mutate: change(relocation.announcement, onlyMonth) });
      expect(r.requested).toContain(url);
      expect(r.outcome.status, r.outcome.diagnostics.map((d) => d.code).join(', ')).toBe('success');
      expect(row(r.outcome, slug).facts).toMatchObject({
        locationIds: [OFFSITE['COLUMBIA THEATER']],
        schedule: { show: { localDate: '2026-12-09' } },
        notices: [
          { kind: 'relocation', text: relocation.announcement, priorLocationIds: [LOCATION] },
        ],
      });
    },
  );
  it.each([
    'Das Konzert wurde vom Columbia Theater verlegt!',
    'Das Konzert wurde vom Lido ins Unbekannt verlegt!',
    'Das Konzert wurde nicht vom Lido ins Columbia Theater verlegt!',
    'Das Konzert wurde vielleicht vom Lido ins Columbia Theater verlegt!',
    `${relocation.announcement} Die Show wurde in den Festsaal Kreuzberg verlegt.`,
    `${relocation.announcement} Die Show wurde ins Unbekannt verlegt.`,
    'Das Konzert wurde vom 25.02. auf den 16.11. verschoben!',
  ])('does not close inventory with unresolved claims: %s', async (announcement) => {
    const r = await source({ mutate: change(announcement, true) });
    expect(r.requested).toContain(url);
    expect(r.outcome.scopeComplete).toBe(false);
    expect(r.outcome.status).not.toBe('success');
  });
  it('does not use a destination from a different selected title', async () => {
    const r = await source({ mutate: change(relocation.announcement, false, true) });
    expect(r.requested).toContain(url);
    expect(r.outcome.scopeComplete).toBe(false);
    expect(r.outcome.status).not.toBe('success');
  });
  it('rejects disagreement between a detail subtitle and its body', async () => {
    const r = await source({
      mutate(g) {
        change(relocation.announcement, false)(g);
        g.set(url, g.get(url)!.replace(relocation.subtitle, 'HOCHVERLEGT INS KESSELHAUS.'));
      },
    });
    expect(r.requested).toContain(url);
    expect(r.outcome.scopeComplete).toBe(false);
  });
  it('keeps the graph incomplete when the moved slot detail cannot be read', async () => {
    const r = await source({ mutate: change(relocation.announcement, true), fail: url });
    expect(r.requested).toContain(url);
    expect(r.outcome.scopeComplete).toBe(false);
  });
});
describe('Lido paired date changes', async () => {
  const { notice, ticketUrl } = JSON.parse(
    await readFile(
      new URL('./fixtures/lido-audit/paired-date-change.json', import.meta.url),
      'utf8',
    ),
  ) as { notice: string; ticketUrl: string };
  const old = fixture.cards.find((c) => c.url.endsWith('/2027-03-05-south-arcade'))!;
  const next = fixture.cards.find((c) => c.url.endsWith('/2027-11-13-laura-cox'))!;
  const oldCard = old.html.replace(/(__subtitle">)[\s\S]*?<\/div>/, '$1Live 2027</div>');
  const nextCard = next.html.replace('>LAURA COX</a>', '>SOUTH ARCADE</a>');
  const detail = (card: string, body: string, ticket: string) =>
    `<html><body>${card.replace('<article ', '<header ').replace('</article>', '</header>')}${body ? `<div class="event-description__text">${body}</div>` : ''}<div class="event-purchase"><a class="purchase-option__button" href="${ticket}">Tickets</a></div></body></html>`;
  const paired = (g: Map<string, string>) => {
    for (const [url, body] of g)
      g.set(url, body.replace(old.html, oldCard).replace(next.html, nextCard));
    g.set(old.url, detail(oldCard, notice, ticketUrl));
    g.set(next.url, detail(nextCard, '', ticketUrl));
  };
  it('retires only the proved old slot and retains the literal notice on the distinct replacement', async () => {
    const r = await source({ mutate: paired });
    expect(r.outcome.status, r.outcome.diagnostics.map((d) => d.code).join(', ')).toBe('success');
    expect(r.requested).toContain(next.url);
    expect(r.outcome.observations.some((o) => o.eventUrl === old.url)).toBe(false);
    const changed = r.outcome.observations.find((o) => o.eventUrl === next.url)!;
    expect(changed.identity.occurrenceKey).toBe(next.url);
    expect(changed.identity.aliases).toEqual([]);
    expect(changed.facts).toMatchObject({
      lifecycle: 'rescheduled',
      schedule: { show: { localDate: '2027-11-13' } },
      locationIds: [LOCATION],
      notices: [
        {
          kind: 'reschedule',
          text: notice,
          priorSchedule: { show: { localDate: '2027-03-05' } },
          priorLocationIds: [],
        },
      ],
    });
    expect(changed.facts.notices[0]!.evidence.map((e) => e.url)).toEqual(
      expect.arrayContaining([old.url, next.url]),
    );
  });
  it.each([
    'different ticket',
    'moved replacement',
    'Das Konzert entfällt.',
    'Das Konzert findet nicht statt.',
    'wrong prior date',
    'ambiguous target',
    'generic link',
    'replacement date missing in detail',
    'replacement cancellation in tail selector',
  ])('keeps the graph incomplete with %s', async (fault) => {
    const r = await source({
      mutate(g) {
        paired(g);
        if (fault === 'different ticket')
          g.set(next.url, detail(nextCard, '', ticketUrl + '-other'));
        if (fault === 'moved replacement')
          g.set(next.url, detail(nextCard, relocation.announcement, ticketUrl));
        if (fault === 'Das Konzert entfällt.' || fault === 'Das Konzert findet nicht statt.')
          g.set(next.url, detail(nextCard, fault, ticketUrl));
        if (fault === 'wrong prior date')
          g.set(old.url, detail(oldCard, notice.replace('05.03.', '06.03.'), ticketUrl));
        if (fault === 'replacement date missing in detail')
          g.set(
            next.url,
            detail(
              nextCard.replace(/ data-realdate="[^"]*"/, '').replace('>2027</div>', '></div>'),
              '',
              ticketUrl,
            ),
          );
        if (fault === 'replacement cancellation in tail selector') {
          const tail = HOME + '?coming=2027-05-01';
          g.set(
            tail,
            g
              .get(tail)!
              .replace(
                nextCard,
                nextCard.replace(
                  '</article>',
                  '<div class="event-ticket__content__status__label">Abgesagt</div></article>',
                ),
              ),
          );
        }
        if (fault === 'ambiguous target')
          for (const [url, page] of g)
            g.set(
              url,
              page.replace(
                nextCard,
                nextCard + nextCard.replace('2027-11-13-laura-cox', '2027-11-13-second-show'),
              ),
            );
        if (fault === 'generic link')
          for (const url of [old.url, next.url])
            g.set(
              url,
              g.get(url)!.replace(ticketUrl, 'https://landstreicher-konzerte.de/konzerte/'),
            );
      },
    });
    if (fault === 'replacement date missing in detail') expect(r.requested).toContain(next.url);
    expect(r.outcome.scopeComplete).toBe(false);
    expect(r.outcome.status).not.toBe('success');
  });
  it('requires the replacement detail response', async () => {
    const r = await source({ mutate: paired, fail: next.url });
    expect(r.requested).toContain(next.url);
    expect(r.outcome.scopeComplete).toBe(false);
  });
});
describe('Lido incomplete source boundaries', () => {
  it.each([
    ['desktop/mobile disagreement', '>20:00</div>', '>20:15</div>'],
    ['visible/data date conflict', 'data-realdate="2026-11-20', 'data-realdate="2026-11-21'],
    ['weekday', '>Fr</div>', '>Mo</div>'],
    ['missing selected URL', 'href="/events/2026-11-20-cassia"', ''],
    ['unknown relocation', 'HOCHVERLEGT INS KESSELHAUS.', 'HOCHVERLEGT INS UNBEKANNT.'],
    ['negated relocation', 'HOCHVERLEGT INS KESSELHAUS.', 'NICHT HOCHVERLEGT INS KESSELHAUS.'],
    ['new continuation', '</body>', '<a rel="next" href="?page=2">More</a></body>'],
    ['missing selector', 'href="/?month=12&amp;year=2026"', 'href="/?month=12&amp;year=2027"'],
  ])('rejects %s', async (_label, from, to) => {
    const r = await source({
      mutate: (g) => {
        expect(g.get(HOME)).toContain(from);
        g.set(HOME, g.get(HOME)!.replace(from!, to!));
      },
    });
    expect(r.outcome.status).not.toBe('success');
    expect(r.outcome.scopeComplete).toBe(false);
  });
  it('rejects missing identity corroboration and secret-bearing ticket links', async () => {
    for (const mutate of [
      (s: string) =>
        s.replace(
          'https://www.eventim.de/noapp/event/alex-sampson-the-nonstop-flight-tour-lido-22350938/?affiliate=SZ3&amp;utm_campaign=SzeneTickets+GmbH&amp;utm_source=SZ3&amp;utm_medium=dp',
          'https://example.test/no-proof',
        ),
      (s: string) => s.replace('?affiliate=SZ3', '?access_token=secret'),
    ]) {
      const r = await source({
        mutate: (g) => {
          const old = g.get(ALEX2)!;
          const next = mutate(old);
          expect(next).not.toBe(old);
          g.set(ALEX2, next);
        },
      });
      expect(r.outcome.status).not.toBe('success');
    }
  });
  it('withholds graph promotion after a late teaser/detail failure or request cap', async () => {
    for (const fail of [TODAY, ALEX2]) {
      const r = await source({ fail });
      expect(r.outcome.status).not.toBe('success');
      expect(r.outcome.scopeComplete).toBe(false);
      expect(r.outcome.observations.length).toBeGreaterThan(0);
    }
    const limited = await source({ cap: 1 });
    expect(limited.outcome.scopeComplete).toBe(false);
    expect(limited.outcome.partitions[0]!.termination).toBe('request-cap');
  });
  it('recognizes only the two exact Eventim route forms and safe tracking query contract', () => {
    expect(eventimPerformance('https://www.eventim.de/event/name-22350938/')).toBe('22350938');
    expect(
      eventimPerformance('https://www.eventim.de/noapp/event/name-22350938/?affiliate=SZ3'),
    ).toBe('22350938');
    expect(eventimPerformance('https://www.eventim.de/event/name-22350938/?event=999')).toBeNull();
    expect(eventimPerformance('https://example.test/event/name-22350938/')).toBeNull();
  });
});
describe('Lido real collector alias/public composition', () => {
  it('preserves source/canonical identity when either accepted alias survives alone and excludes offsite events', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'lido-alias-')),
      g = graph(),
      requested: string[] = [];
    let i = 0;
    const services = {
      registry: lidoRegistry,
      adapters: { [lidoAdapter.definition.id]: lidoAdapter },
      paths: {
        masterPath: join(dir, 'master.json'),
        reportDirectory: join(dir, 'reports'),
        captureDirectory: join(dir, 'captures'),
        ledgerDirectory: join(dir, 'ledgers'),
      },
      clock: () => stamp,
      allocateRunId: () => `run:lido-alias-${++i}`,
      createRuntime: () => ({ clock: () => stamp, transport: transport(g, requested) }),
    };
    try {
      const first = await collect({ venueIds: ['venue:lido'] }, services);
      expect(first.summary.accepted).toBe(1);
      const sourceId = first.master!.sourceOccurrences.find((o) =>
          o.identity.aliases.includes(ALEX2),
        )!.id,
        canonicalId = first.master!.occurrences.find((o) =>
          o.sourceOccurrenceIds.includes(sourceId),
        )!.id;
      const snapshot = PublicSnapshotSchema.parse(
        exportPublicSnapshot(first.master!, { now: stamp }),
      );
      expect(snapshot.events).toHaveLength(11);
      expect(
        snapshot.events.some((e) => /OATHBREAKER|SOUTH ARCADE|NICHTSEATTLE/.test(e.title)),
      ).toBe(false);
      for (const removed of [ALEX2, ALEX]) {
        const fresh = graph();
        removeCard(fresh, removed);
        g.clear();
        for (const [k, v] of fresh) g.set(k, v);
        const result = await collect({ venueIds: ['venue:lido'] }, services);
        expect(
          result.summary.accepted,
          JSON.stringify({
            summary: result.summary,
            results: result.collection?.results.map((p) => ({
              disposition: p.disposition,
              reasons: p.reasons,
              sources: p.sources.map((s) => s.diagnostics.map((d) => d.code)),
            })),
          }),
        ).toBe(1);
        expect(result.summary.missing).toBe(0);
        expect(
          result.master!.sourceOccurrences.filter((o) =>
            [o.identity.occurrenceKey, ...o.identity.aliases].includes(ALEX2),
          ),
        ).toHaveLength(1);
        const accepted = result.master!.sourceOccurrences.find((o) => o.id === sourceId)!;
        expect(accepted).toBeTruthy();
        expect(
          result.master!.occurrences.find((o) => o.id === canonicalId)!.sourceOccurrenceIds,
        ).toContain(sourceId);
      }
      expect(await readFile(services.paths.masterPath, 'utf8')).toContain(canonicalId);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 15000);
});

const germanEvidence = {
  sourceId: SOURCE,
  runId: RunIdSchema.parse('run:lido-original-german'),
  url: HOME,
  captureHash: german.provenance.sha256,
  locator: 'original-hosted-selected-card',
  excerpt: null,
};
const selectedGerman = (html: string) =>
  parseCard(
    one(document(Buffer.from(html)), (n) => cls(n, 'event-ticket'), 'missing-controlled-card'),
    germanEvidence,
  );
describe('Lido exact original German hosted fields', () => {
  it.each(german.cards)('retains selected original schedule/status/location for $url', (item) => {
    const c = selectedGerman(item.html),
      o = normalize(c, german.provenance.capturedAt, []);
    expect(o.facts.schedule.show?.localDate).toBe(item.expected.localDate);
    expect(o.facts.schedule.show?.localTime).toBe(item.expected.show);
    expect(o.facts.schedule.doors?.localTime).toBe(item.expected.doors);
    expect(o.facts.schedule.doors?.rawText).toBe(`${item.expected.doors} Einlass`);
    expect(o.facts.availability).toBe(item.expected.availability);
    expect(o.facts.lifecycle).toBe('unknown');
    expect(o.facts.locationIds).toEqual([item.expected.location]);
    expect(o.identity.occurrenceKey).toBe(item.url);
    expect(o.facts.sourceLabels.filter((l) => l.field === 'event_type')).toEqual(
      item.expected.rawType === null ? [] : [{ field: 'event_type', value: item.expected.rawType }],
    );
    expect(o.facts.sourceLabels.filter((l) => l.field === 'status')).toEqual(
      item.expected.rawStatusLabel === null
        ? []
        : [{ field: 'status', value: item.expected.rawStatusLabel }],
    );
  });
  it.each([
    ['unknown role', '>Einlass</div>', '>Soundcheck</div>', 'unknown-clock-label'],
    ['duplicate translated doors role', '>Start</div>', '>Doors</div>', 'ambiguous-selected-clock'],
    ['wrong visible year', '>2026</div>', '>2025</div>', 'visible-weekday-mismatch'],
    [
      'wrong mobile weekday',
      '<div class="event-ticket__meta__date__day">Sa</div>',
      '<div class="event-ticket__meta__date__day">Di</div>',
      'responsive-schedule-conflict',
    ],
    ['unknown month', '>November</div>', '>Novembre</div>', 'invalid-visible-date'],
  ])('rejects %s on the genuine selected German row', (_name, from, to, code) => {
    const original = german.cards[0]!.html;
    expect(original).toContain(from);
    expect(() => selectedGerman(original.replace(from!, to!))).toThrow(code);
  });
  it('preserves a negated status label without inferring sold-out availability', () => {
    const original = german.cards.find((c) => c.url.endsWith('/2026-12-06-senta'))!.html;
    expect(original).toContain('>Ausverkauft</div>');
    const card = selectedGerman(original.replace('>Ausverkauft</div>', '>Nicht Ausverkauft</div>'));
    const { facts } = normalize(card, stamp, []);
    expect(facts.availability).toBe('unknown');
    expect(facts.notices).toMatchObject([{ kind: 'other', text: 'Nicht Ausverkauft' }]);
  });
  it.each([
    ['german', 'Abgesagt'],
    ['english', 'cancelled'],
  ])('keeps the dated %s Lido card and its literal cancellation', async (language, text) => {
    const html = await readFile(
      new URL(`./fixtures/lido-audit/cancelled-${language}.html`, import.meta.url),
      'utf8',
    );
    const { eventUrl, facts } = normalize(selectedGerman(html), '2026-12-08T14:13:00.000Z', []);
    expect(eventUrl).toBe(HOME + 'events/2027-01-29-reverend-hardy-hardon---the-church-of-elvis');
    expect(facts.title).toBe('REVEREND HARDY HARDON & THE CHURCH OF ELVIS');
    expect(facts.schedule.show?.localDate).toBe('2027-01-29');
    expect(facts.locationIds).toEqual([LOCATION]);
    expect(facts.lifecycle).toBe('cancelled');
    expect(facts.availability).toBe('unknown');
    expect(facts.notices).toMatchObject([{ kind: 'cancellation', text }]);
  });
  it('retains the selected German move and rejects its negation', () => {
    const original = german.cards.find((c) => c.url.endsWith('/2026-12-09-oathbreaker'))!.html;
    expect(original).toContain('>Verlegt</div>');
    expect(() =>
      selectedGerman(
        original.replace('HOCHVERLEGT INS KESSELHAUS.', 'NICHT HOCHVERLEGT INS KESSELHAUS.'),
      ),
    ).toThrow('unsupported-relocation-notice');
  });
  it('resolves witnessed Freitag only through a full selected date and complete controlled inventory', async () => {
    const g = germanGraph(),
      requested: string[] = [],
      r = await collectLidoSource(
        {
          runId: RunIdSchema.parse('run:lido-friday-positive'),
          scope: { kind: 'date-bounded', from: '2026-11-19', to: null },
        },
        lidoRegistry.sources[0]!,
        { transport: transport(g, requested), clock: () => german.provenance.capturedAt },
      );
    expect(r.status, JSON.stringify(r.diagnostics.map((d) => d.code))).toBe('success');
    expect(r.observations.find((o) => o.eventUrl === CASSIA)!.facts.schedule.show?.localDate).toBe(
      '2026-11-20',
    );
    expect(requested).toContain(CASSIA);
    expect(
      r.observations.find((o) => o.identity.aliases.includes(ALEX2))!.identity.occurrenceKey,
    ).toBe(ALEX);
  });
  it('rejects Freitag when the selected full date is Thursday', async () => {
    const g = germanGraph(),
      original = g.get(CASSIA)!,
      changed = original
        .replaceAll('data-realdate="2026-11-20', 'data-realdate="2026-11-19')
        .replaceAll('>20</div>', '>19</div>')
        .replaceAll('>20.11.</div>', '>19.11.</div>')
        .replaceAll('>Fr</div>', '>Do</div>');
    expect(changed).not.toBe(original);
    g.set(CASSIA, changed);
    const calls: string[] = [],
      r = await collectLidoSource(
        {
          runId: RunIdSchema.parse('run:lido-friday-thursday-reject'),
          scope: { kind: 'date-bounded', from: '2026-11-19', to: null },
        },
        lidoRegistry.sources[0]!,
        { transport: transport(g, calls), clock: () => german.provenance.capturedAt },
      );
    expect(r.status).not.toBe('success');
    expect(r.diagnostics.some((d) => d.code === 'teaser-weekday-date-conflict')).toBe(true);
  });
  it('uses an explicit next-week Friday date without guessing the closest week from the teaser', async () => {
    const g = germanGraph(),
      original = g.get(CASSIA)!,
      changed = original
        .replaceAll('data-realdate="2026-11-20', 'data-realdate="2026-11-27')
        .replaceAll('>20</div>', '>27</div>')
        .replaceAll('>20.11.</div>', '>27.11.</div>');
    expect(changed).not.toBe(original);
    g.set(CASSIA, changed);
    const calls: string[] = [],
      r = await collectLidoSource(
        {
          runId: RunIdSchema.parse('run:lido-friday-next-week-explicit'),
          scope: { kind: 'date-bounded', from: '2026-11-19', to: null },
        },
        lidoRegistry.sources[0]!,
        { transport: transport(g, calls), clock: () => german.provenance.capturedAt },
      );
    expect(r.status, JSON.stringify(r.diagnostics.map((d) => d.code))).toBe('success');
    expect(r.observations.find((o) => o.eventUrl === CASSIA)!.facts.schedule.show?.localDate).toBe(
      '2026-11-27',
    );
  });
  it('rejects Heute when selected detail is tomorrow', async () => {
    const g = germanGraph();
    for (const [u, b] of g)
      if (new URL(u).pathname === '/') g.set(u, b.replace('>Freitag</div>', '>Heute</div>'));
    const calls: string[] = [],
      r = await collectLidoSource(
        {
          runId: RunIdSchema.parse('run:lido-today-tomorrow-reject'),
          scope: { kind: 'date-bounded', from: '2026-11-19', to: null },
        },
        lidoRegistry.sources[0]!,
        { transport: transport(g, calls), clock: () => german.provenance.capturedAt },
      );
    expect(r.status).not.toBe('success');
    expect(r.diagnostics.some((d) => d.code === 'teaser-today-date-conflict')).toBe(true);
  });
  it.each([
    ['observed 23:59 party', '23:59', 'Party', true],
    ['earlier party', '22:30', 'Party', false],
    ['23:59 concert', '23:59', 'Concert', false],
  ])('validates a prior-night Today teaser: %s', async (_, clock, type, accepted) => {
    const overnight = JSON.parse(
      await readFile(
        new URL('./fixtures/lido-audit/overnight-teaser.json', import.meta.url),
        'utf8',
      ),
    ) as { captureTime: string; eventPath: string; teaser: string; detail: string };
    const g = graph(),
      calls: string[] = [],
      overnightUrl = HOME + overnight.eventPath;
    g.set(HOME, g.get(HOME)!.replace(fixture.teaser, overnight.teaser.replace('23:59', clock)));
    g.set(
      overnightUrl,
      overnight.detail.replaceAll('23:59', clock).replace('>Party<', `>${type}<`),
    );
    const result = await lidoAdapter.collect(
      {
        runId: RunIdSchema.parse('run:lido-overnight-teaser'),
        scope: { kind: 'date-bounded', from: '2026-12-05', to: null },
      },
      { transport: transport(g, calls), clock: () => overnight.captureTime },
    );
    expect(calls.filter((url) => url === overnightUrl)).toHaveLength(1);
    const outcome = result.sources[0]!;
    if (!accepted) {
      expect(outcome.status).not.toBe('success');
      expect(outcome.diagnostics.map((d) => d.code)).toContain('teaser-today-date-conflict');
      return;
    }
    expect(outcome.status, JSON.stringify(outcome.diagnostics.map((d) => d.code))).toBe('success');
    expect(outcome.scopeComplete).toBe(true);
    expect(outcome.observations.map((o) => o.identity.occurrenceKey).sort()).toEqual(
      [
        '2026-06-30-demented-are-go-',
        '2026-12-06-senta',
        '2026-12-09-georgia-cavallo',
        '2026-12-09-oathbreaker',
        '2027-02-14-alex-sampson',
        '2027-03-05-south-arcade',
        '2027-03-15-dea-matrona',
        '2027-04-30-nichtseattle',
        '2027-11-13-laura-cox',
      ].map((id) => HOME + 'events/' + id),
    );
  });
  it('does not fetch a localized teaser detail when its full selected listing row is already present', async () => {
    const g = germanGraph(true),
      calls: string[] = [],
      r = await collectLidoSource(
        {
          runId: RunIdSchema.parse('run:lido-friday-already-listed'),
          scope: { kind: 'date-bounded', from: '2026-11-19', to: null },
        },
        lidoRegistry.sources[0]!,
        { transport: transport(g, calls), clock: () => german.provenance.capturedAt },
      );
    expect(r.status, JSON.stringify(r.diagnostics.map((d) => d.code))).toBe('success');
    expect(calls).not.toContain(CASSIA);
    expect(calls).toHaveLength(10);
  });
});
