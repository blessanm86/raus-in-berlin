import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DE as BI_DE, EN as BI_EN } from '../dist/venues/bi-nuu/definition.js';
import { HOME as THEATER } from '../dist/venues/columbia-theater/definition.js';
import { HOME as LIDO, LOCATION, OFFSITE } from '../dist/venues/lido/definition.js';
import { cases as biCases, graph as biGraph, inventory } from '../tests/bi-nuu-fixture.ts';
import {
  ALEX,
  ALEX2,
  TODAY,
  fixture as lidoFixture,
  graph as lidoGraph,
} from '../tests/lido-fixture.ts';

const identities = (outcome) =>
  outcome.observations.map((row) => [row.id, row.identity, row.payloadHash]);
const bound = (e, url, body) =>
  e.url === url && e.captureHash === createHash('sha256').update(body).digest('hex');

export async function runBatchCases(parity, fixture) {
  const theatreRows = fixture('columbia-theater/cases.json');
  const theatreGraph = (rows) =>
    new Map([
      [
        THEATER,
        `<!doctype html><html><head><link rel="canonical" href="${THEATER}"></head><body><section class="events">${rows.map((v) => v.card).join('')}</section><footer class="site-footer"></footer><script>const events = ${JSON.stringify(rows.map((v) => v.selected))};</script></body></html>`,
      ],
    ]);
  const bi = new Map([...biGraph()].map(([url, body]) => [url, body.toString()]));
  const lido = lidoGraph();
  const profiles = [
    {
      venue: 'bi-nuu',
      graph: bi,
      routes: [...bi.keys()],
      ids: [
        'ylby4nhhd4ugknn',
        'h121snolgv684ji',
        'p858vjvye79vewl',
        '4o5wvdeqvojixn4',
        'qreb5goudypnj4p',
      ],
      required: `${BI_EN}/qreb5goudypnj4p`,
      async distinctive(run, prior) {
        for (const row of prior.observations)
          for (const url of [BI_EN, BI_DE, `${BI_EN}/${row.identity.nativePerformanceId}`])
            assert(row.evidence.some((e) => bound(e, url, bi.get(url))));
        const rows = structuredClone(biCases.slice(0, 5));
        rows[0].listingSubtitle = 'Conflicting German inventory subtitle';
        const body = inventory(rows, 'de').toString();
        const result = await run('bilingual-disagreement', new Map(bi).set(BI_DE, body), {
          previous: prior,
          disposition: 'quarantined',
        });
        assert(
          result.diagnostics.some(
            (d) =>
              d.code === 'language-inventory-disagreement' &&
              d.evidence.some((e) => bound(e, BI_DE, body)),
          ),
        );
      },
    },
    {
      venue: 'columbia-theater',
      graph: theatreGraph(theatreRows),
      routes: [THEATER],
      ids: [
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
      ],
      required: THEATER,
      async distinctive(run, prior) {
        const moved = fixture('columbia-theater/lido-relocation.json');
        const rows = [...theatreRows];
        rows.splice(
          rows.findIndex((row) => row.id === '27826'),
          0,
          moved,
        );
        const graph = theatreGraph(rows);
        const result = await run('unresolved-relocation', graph, { previous: prior });
        assert.deepEqual(identities(result), identities(prior));
        assert(
          result.diagnostics.some(
            (d) =>
              d.code === 'row-dropped-unresolved-relocation' &&
              d.evidence.some((e) => bound(e, THEATER, graph.get(THEATER))),
          ),
        );
        assert(
          result.diagnostics.some(
            (d) =>
              d.code === 'dropped-row-status-notice' &&
              d.message === 'Das Konzert wurde ins Lido verlegt.' &&
              d.evidence.some(
                (e) => e.locator.includes('28021') && bound(e, THEATER, graph.get(THEATER)),
              ),
          ),
        );
      },
    },
    {
      venue: 'lido',
      graph: lido,
      routes: [
        ...[...lido.keys()].filter((url) => new URL(url).pathname === '/'),
        TODAY,
        ALEX,
        ALEX2,
      ],
      scope: { kind: 'date-bounded', from: '2026-11-18', to: null },
      referenceTime: lidoFixture.referenceTime,
      required: ALEX2,
      distinctive(_run, prior) {
        assert.equal(prior.observations.length, 14);
        for (const [slug, location] of [
          ['2026-12-09-oathbreaker', OFFSITE.KESSELHAUS],
          ['2027-03-05-south-arcade', OFFSITE['COLUMBIA THEATER']],
          ['2027-04-30-nichtseattle', OFFSITE['FESTSAAL KREUZBERG']],
        ]) {
          const moved = prior.observations.find((row) => row.eventUrl === `${LIDO}events/${slug}`);
          assert.deepEqual(moved.facts.locationIds, [location]);
          assert.deepEqual(
            moved.facts.notices.find((n) => n.kind === 'relocation').priorLocationIds,
            [LOCATION],
          );
        }
      },
    },
  ];
  for (const { venue, graph, routes, required, distinctive, ids, ...context } of profiles) {
    const run = (label, responses, { urls = routes, ...options } = {}) =>
      parity(venue, label, responses, {
        ...context,
        expectRequests: urls.length,
        expectTrace: urls.map((url) => [url, 'text/html']),
        ...options,
      });
    const prior = await run('complete', graph, { ids });
    const snapshot = JSON.stringify(prior);
    const repeat = await run('prior', graph, { ids, previous: prior });
    assert.deepEqual(identities(repeat), identities(prior));
    const failed = await run('required-503', graph, {
      urls: routes.flatMap((url) => (url === required ? [url, url, url] : [url])),
      failure: required,
      previous: prior,
      disposition: 'quarantined',
    });
    assert.equal(failed.scopeComplete, false);
    await distinctive?.(run, prior);
    assert.equal(JSON.stringify(prior), snapshot);
  }
}
