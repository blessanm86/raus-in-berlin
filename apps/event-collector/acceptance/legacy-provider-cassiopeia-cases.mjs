import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { SourceTransport } from '../dist/sources/transport.js';
import { cassiopeiaAdapter } from '../dist/venues/cassiopeia/adapter.js';
import {
  BUILDING,
  CLUB,
  GARDEN,
  GARDEN_LOCATION,
  HOME,
} from '../dist/venues/cassiopeia/definition.js';

export async function runCassiopeiaCases({
  run,
  bundleAdapter,
  fixture,
  fixtureOptions,
  containers,
}) {
  const venue = 'cassiopeia';
  const bundle = bundleAdapter(venue);
  const baselineContainers = containers();
  const club = HOME + 'club';
  const garden = HOME + 'sommergarten';
  const scope = { kind: 'all-published' };
  const referenceTime = '2026-11-18T18:00:00.000Z';
  const { fixtures } = fixture('cassiopeia-audit/heldout.json');
  const listing = (cards, page = 1, total = 1, navigation = '') =>
    `<div class="event-list-wrapper w-dyn-list">${cards.map((f) => f.card).join('')}<div class="w-page-count" aria-label="Page ${page} of ${total}">${page} / ${total}</div>${navigation}</div>`;
  const graph = new Map([
    [club, listing(fixtures)],
    ...fixtures.map((f) => [f.expected.url, f.detail]),
    [
      garden,
      '<div class="event-list-wrapper w-dyn-list"><div class="empty-state w-dyn-empty">Keine Veranstaltungen</div></div>',
    ],
  ]);
  const urls = [...graph.keys()];
  const report = (label, data) => {
    assert.equal(containers(), baselineContainers);
    console.log(JSON.stringify({ venue, label, ...data }));
  };
  const request = (label) => ({
    venue,
    bundle,
    runId: `run:cassiopeia-${label}`,
    scope,
    referenceTime,
  });
  async function parity(
    label,
    { input = graph, expected = urls, rows = [4, 0], previousSources, failure, reasons = [] } = {},
  ) {
    const params = request(label);
    const directTrace = [],
      trace = [];
    const direct = await cassiopeiaAdapter.collect(params, {
      transport: new SourceTransport(
        fixtureOptions(params.runId, input, directTrace, {
          failure,
          now: () => Date.parse(referenceTime),
        }),
      ),
      previousSources,
      referenceTime,
      clock: () => referenceTime,
    });
    const { result, measurement } = await run({
      ...params,
      previousSources,
      fixture: fixtureOptions(params.runId, input, trace, { failure }),
    });
    const json = JSON.stringify(result);
    assert.equal(json, JSON.stringify(direct), `${label}: serialized provider result differs`);
    assert.deepEqual(trace, directTrace);
    assert.deepEqual(
      trace,
      expected.map((url) => [url, 'application/json,text/html,text/plain;q=0.9']),
    );
    assert.deepEqual(
      result.sources.map((s) => s.sourceId),
      [CLUB, GARDEN],
    );
    const gardenStart = expected.indexOf(garden);
    assert.deepEqual(
      result.sources.map((s) => s.requestCount),
      [gardenStart, expected.length - gardenStart],
    );
    assert.equal(measurement.requestCount, expected.length);
    assert.deepEqual(
      result.sources.map((s) => s.observations.length),
      rows,
    );
    assert.deepEqual(
      result.reasons.map((d) => d.code),
      reasons,
    );
    assert.equal(result.disposition, reasons.length ? 'quarantined' : 'accepted');
    assert.deepEqual(
      result.acceptedPartitions,
      reasons.length
        ? []
        : [CLUB, GARDEN].map((sourceId) => ({ sourceId, partitionId: 'source-programme' })),
    );
    report(label, {
      trace,
      disposition: result.disposition,
      sources: result.sources.map(({ sourceId, status, requestCount, observations }) => ({
        sourceId,
        status,
        requestCount,
        rows: observations.length,
      })),
      resultBytes: Buffer.byteLength(json),
      resultHash: createHash('sha256').update(json).digest('hex'),
      ...measurement,
    });
    return new Map(result.sources.map((s) => [s.sourceId, s]));
  }

  const previousSources = await parity('complete');
  const repeat = await parity('repeat', { previousSources });
  const identities = (source) =>
    source.observations.map(({ id, identity, firstSeenAt, payloadHash }) => ({
      id,
      identity,
      firstSeenAt,
      payloadHash,
    }));
  assert.deepEqual(identities(repeat.get(CLUB)), identities(previousSources.get(CLUB)));
  const late = await parity('late-garden-503', {
    previousSources,
    failure: garden,
    expected: [...urls, garden, garden],
    reasons: ['source-not-accepted'],
  });
  assert.equal(late.get(CLUB).status, 'success');
  assert.notEqual(late.get(GARDEN).status, 'success');
  assert(
    late
      .get(GARDEN)
      .diagnostics.some(
        (d) => d.code === 'transport-http-503' && d.evidence.some((e) => e.url === garden),
      ),
  );

  // Preserve the saved markup shape but use distinct, controlled titles, routes, rooms and tickets.
  const gardenEvents = [fixtures[0], fixtures[3]].map(({ card, detail, expected }, i) => {
    const url = HOME + `event/offline-garden-${i + 1}`;
    const title = `Controlled Garden set ${i + 1}`;
    return {
      url,
      title,
      card: card
        .replace(new URL(expected.url).pathname, new URL(url).pathname)
        .replaceAll(expected.title, title),
      detail: detail
        .replaceAll(expected.canonicalURL, url)
        .replaceAll(expected.title, title)
        .replaceAll('Cassiopeia Berlin', 'Cassiopeia Sommergarten')
        .replaceAll(
          expected.ticketURL,
          `https://www.eventim.de/noapp/event/offline-garden-${900000 + i}`,
        ),
    };
  });
  const hiddenDetail = HOME + 'event/offline-hidden-garden';
  const populated = new Map(graph).set(
    garden,
    listing(
      gardenEvents,
      1,
      1,
      `<div hidden><div class="event-item"><a class="event-wrapper" href="${hiddenDetail}">Hidden</a></div></div>`,
    ),
  );
  for (const { url, detail } of gardenEvents) populated.set(url, detail);
  const both = {
    input: populated,
    expected: [...urls, ...gardenEvents.map((e) => e.url)],
    rows: [4, 2],
  };
  const populatedPrior = await parity('both-populated', both);
  const populatedRepeat = await parity('both-populated-repeat', {
    ...both,
    previousSources: populatedPrior,
  });
  for (const sourceId of [CLUB, GARDEN])
    assert.deepEqual(
      identities(populatedRepeat.get(sourceId)),
      identities(populatedPrior.get(sourceId)),
    );
  const clubRows = populatedRepeat.get(CLUB).observations;
  const gardenRows = populatedRepeat.get(GARDEN).observations;
  assert.deepEqual(identities(populatedRepeat.get(CLUB)), identities(previousSources.get(CLUB)));
  for (const row of clubRows) {
    assert.equal(row.identity.sourceId, CLUB);
    assert.deepEqual(row.facts.locationIds, [BUILDING]);
  }
  for (const { url, title } of gardenEvents) {
    const row = gardenRows.find((o) => o.eventUrl === url);
    assert(row, `Garden must own ${url}`);
    assert.equal(row.detailUrl, url);
    assert.equal(row.facts.title, title);
    assert.deepEqual(row.facts.locationIds, [GARDEN_LOCATION]);
    assert.equal(row.identity.sourceId, GARDEN);
    assert(
      clubRows.every(
        (clubRow) =>
          clubRow.id !== row.id && clubRow.identity.occurrenceKey !== row.identity.occurrenceKey,
      ),
    );
    assert.deepEqual([...new Set(row.evidence.map((e) => e.url))].sort(), [garden, url].sort());
  }
  const failedDetail = gardenEvents[1].url;
  const lateDetail = await parity('late-garden-detail-503', {
    ...both,
    previousSources: populatedPrior,
    failure: failedDetail,
    expected: [...both.expected, failedDetail, failedDetail],
    rows: [4, 1],
    reasons: ['source-not-accepted'],
  });
  assert.equal(lateDetail.get(CLUB).status, 'success');
  assert.notEqual(lateDetail.get(GARDEN).status, 'success');
  assert.equal(lateDetail.get(GARDEN).observations[0].eventUrl, gardenEvents[0].url);
  assert(
    lateDetail
      .get(GARDEN)
      .diagnostics.some(
        (d) =>
          d.code === 'transport-http-503' &&
          d.evidence.some(
            (e) =>
              e.url === failedDetail &&
              e.captureHash === createHash('sha256').update('Controlled 503').digest('hex'),
          ),
      ),
  );

  const next = club + '?Fixture_page=2';
  await parity('club-pagination', {
    input: new Map(graph)
      .set(
        club,
        listing(fixtures.slice(0, 2), 1, 2, `<a class="w-pagination-next" href="${next}">Next</a>`),
      )
      .set(
        next,
        listing(
          fixtures.slice(2),
          2,
          2,
          `<a class="w-pagination-previous" href="${club}?Fixture_page=1">Previous</a>`,
        ),
      ),
    expected: [club, next, ...urls.slice(1)],
  });

  const canonical = fixtures[0].expected.canonicalURL;
  assert.notEqual(new URL(canonical).hostname, new URL(urls[1]).hostname);
  await parity('club-canonical-detail', {
    input: new Map(graph)
      .set(urls[1], { status: 302, body: null, headers: { location: canonical } })
      .set(canonical, graph.get(urls[1])),
    expected: [club, urls[1], canonical, ...urls.slice(2)],
  });

  async function rejected(label, code, { input = graph, failure, ...opts }, expectedFetches) {
    const trace = [];
    const params = request(label);
    await assert.rejects(
      run({
        ...params,
        fixture: fixtureOptions(params.runId, input, trace, { failure }),
        ...opts,
      }),
      { code },
    );
    assert.deepEqual(
      trace.map(([url]) => url),
      expectedFetches,
    );
    report(label, { code, physicalRequests: trace.length, removed: true });
  }
  const changeResult = (mutate) =>
    bundleAdapter(
      venue,
      `({ ...adapter, async collect(request, services) {
    const result = await adapter.collect(request, services);
    (${mutate.toString()})(result.sources);
    return result;
  } })`,
    );
  for (const [label, change] of [
    ['missing-result', (sources) => sources.pop()],
    [
      'duplicate-result',
      (sources) => {
        sources[1] = sources[0];
      },
    ],
    [
      'foreign-result',
      (sources) => {
        const s = sources[1];
        s.sourceId = 'source:foreign-cassiopeia';
        for (const ref of [
          ...s.scopeEvidence,
          ...s.partitions.flatMap((p) => [
            ...p.terminationEvidence,
            ...p.emptyEvidence,
            ...p.warnings.flatMap((w) => w.evidence),
          ]),
          ...s.diagnostics.flatMap((d) => d.evidence),
        ])
          ref.sourceId = s.sourceId;
      },
    ],
    [
      'cross-source-receipt',
      ([clubOutcome, gardenOutcome]) => {
        gardenOutcome.scopeEvidence = clubOutcome.scopeEvidence.map((e) => ({
          ...e,
          sourceId: gardenOutcome.sourceId,
        }));
      },
    ],
    [
      'wrong-physical-count',
      ([clubOutcome, gardenOutcome]) => {
        clubOutcome.requestCount--;
        gardenOutcome.requestCount++;
      },
    ],
  ])
    await rejected(label, 'invalid-outcome', { bundle: changeResult(change) }, urls);
  await rejected(
    'swapped-priors',
    'invalid-outcome',
    {
      previousSources: new Map([
        [CLUB, previousSources.get(GARDEN)],
        [GARDEN, previousSources.get(CLUB)],
      ]),
    },
    [],
  );

  const script = (requests, checkReply = () => {}) =>
    Buffer.from(`
    const assert = require('node:assert/strict');
    const rl = require('node:readline').createInterface({ input: process.stdin });
    const it = rl[Symbol.asyncIterator]();
    (async () => {
      await it.next();
      for (const [i, [sourceId, url]] of ${JSON.stringify(requests)}.entries()) {
        process.stdout.write(JSON.stringify({ type: 'get', id: i + 1, sourceId, url }) + '\\n');
        (${checkReply.toString()})(i, JSON.parse((await it.next()).value));
      }
    })();
  `);
  await rejected('wrong-calendar-root', 'protocol', { bundle: script([[GARDEN, club]]) }, []);
  await rejected(
    'wrong-calendar-detail',
    'protocol',
    {
      bundle: script([
        [CLUB, club],
        [GARDEN, garden],
        [GARDEN, urls[1]],
      ]),
    },
    [club, garden],
  );

  const redirectTrace = [];
  const redirect = request('same-host-cross-source-redirect');
  const { result: denied } = await run({
    ...redirect,
    fixture: {
      sleep: async () => {},
      fetch: async (url) => {
        redirectTrace.push(url);
        assert(graph.has(url));
        return url === garden
          ? new Response(null, { status: 302, headers: { location: club } })
          : new Response(graph.get(url), { headers: { 'content-type': 'text/html' } });
      },
    },
  });
  // Club fetches all linked detail pages before the garden's cross-source redirect is denied.
  assert.deepEqual(redirectTrace, urls);
  assert.equal(denied.sources[0].status, 'success');
  assert(denied.sources[1].diagnostics.some((d) => d.code === 'transport-policy'));
  assert.deepEqual(denied.acceptedPartitions, []);
  report('same-host-cross-source-redirect', {
    physicalRequests: redirectTrace.length,
    removed: true,
  });

  const timeout = request('per-source-deadline');
  const timeoutTrace = [];
  let now = Date.parse(referenceTime);
  const { result: expired } = await run({
    ...timeout,
    fixture: {
      ...fixtureOptions(timeout.runId, graph, timeoutTrace, { now: () => now }),
      recordedCaptureTime: () => {
        // Complete the Club root at the source deadline, inside the provider deadline.
        if (timeoutTrace.length === 1) now += 180_000;
        return referenceTime;
      },
    },
  });
  assert.deepEqual(
    timeoutTrace.map(([url]) => url),
    [club, garden],
  );
  assert(expired.sources[0].diagnostics.some((d) => d.code === 'transport-timeout'));
  assert.equal(expired.sources[1].status, 'success');
  assert.deepEqual(expired.acceptedPartitions, []);
  report('per-source-deadline', { physicalRequests: timeoutTrace.length, removed: true });

  // 53 three-attempt 503s leave one Club attempt. Garden still has its full budget.
  const clubLimits = Array.from({ length: 54 }, () => [CLUB, club]);
  await rejected(
    'per-source-attempt-cap',
    'protocol',
    {
      failure: club,
      bundle: script([...clubLimits, [GARDEN, garden], [GARDEN, club]], (i, reply) => {
        if (i === 53) {
          assert.equal(reply.remaining, 0);
          assert.equal(reply.error.code, 'limit');
        }
        if (i === 54) {
          assert.equal(reply.remaining, 159);
          assert.equal(reply.response.status, 200);
        }
      }),
    },
    [...Array(160).fill(club), garden],
  );

  const cap = [
    ...Array.from({ length: 64 }, () => [CLUB, club]),
    ...Array.from({ length: 65 }, () => [GARDEN, garden]),
  ];
  await rejected(
    'shared-get-cap',
    'request-cap',
    { bundle: script(cap) },
    cap.slice(0, 128).map(([, url]) => url),
  );

  // Neither source alone reaches the combined 64 MiB ceiling. Each reply is below 5 MB.
  const large = { body: 'x'.repeat(4_800_000), headers: { 'content-type': 'text/plain' } };
  const largeGets = [...cap.slice(0, 7), ...cap.slice(64, 71)];
  await rejected(
    'shared-body-cap',
    'body-cap',
    {
      bundle: script(largeGets),
      input: new Map([
        [club, large],
        [garden, large],
      ]),
    },
    largeGets.map(([, url]) => url),
  );

  const withNotice = new Map(graph).set(
    urls[1],
    graph.get(urls[1]) +
      '<div class="paragraph events">Verlegt von der Neuen Zukunft ins cassiopeia!</div>',
  );
  const noticePrior = await parity('notice-prior', { input: withNotice });
  const announced = noticePrior
    .get(CLUB)
    .observations.find((row) => row.eventUrl === urls[1] || row.detailUrl === urls[1]);
  assert(announced?.facts.notices.some((n) => n.kind === 'relocation'));
  announced.identity.occurrenceKey = 'https://www.cassiopeia-berlin.de/event/historical-identity';
  const skipBaseline = bundleAdapter(
    venue,
    `({ ...adapter, collect(request, services) {
    return adapter.collect(request, { ...services, previousSources: undefined });
  } })`,
  );
  const lost = await parity('normalized-notice-loss', {
    previousSources: noticePrior,
    reasons: ['source-not-accepted'],
  });
  assert(
    lost.get(CLUB).diagnostics.some((d) => d.code === 'normalized-critical-field-loss-review'),
  );
  await rejected(
    'guest-omits-normalized-notice-loss',
    'invalid-outcome',
    { previousSources: noticePrior, bundle: skipBaseline },
    urls,
  );

  const countPrior = structuredClone(previousSources);
  const priorClub = countPrior.get(CLUB);
  priorClub.observations = Array.from({ length: 10 }, (_, i) => {
    const row = structuredClone(priorClub.observations[0]);
    row.id = `observation:cassiopeia-prior-${i}`;
    row.identity.occurrenceKey = `https://www.cassiopeia-berlin.de/event/prior-${i}`;
    return row;
  });
  priorClub.partitions[0].recordCount = 10;
  const dropped = await parity('normalized-count-drop', {
    previousSources: countPrior,
    reasons: ['source-not-accepted'],
  });
  assert(dropped.get(CLUB).diagnostics.some((d) => d.code === 'normalized-count-drop-review'));
  await rejected(
    'guest-omits-normalized-count-drop',
    'invalid-outcome',
    { previousSources: countPrior, bundle: skipBaseline },
    urls,
  );
}
