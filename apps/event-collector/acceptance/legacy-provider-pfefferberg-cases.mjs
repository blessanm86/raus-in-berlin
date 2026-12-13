import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { SourceTransport } from '../dist/sources/transport.js';
import { pfefferbergAdapter } from '../dist/venues/pfefferberg-theater/adapter.js';
import { pfefferbergRegistry } from '../dist/venues/pfefferberg-theater/definition.js';

export async function runPfefferbergCases({
  run,
  bundleAdapter,
  fixture,
  fixtureOptions,
  containers,
}) {
  const venue = 'pfefferberg-theater';
  const bundle = bundleAdapter(venue);
  const baselineContainers = containers();
  const referenceTime = '2026-10-28T05:10:11.441Z';
  const scope = { kind: 'all-published' };
  const { calendars } = fixture('pfefferberg-audit/inventory.json');
  const { details } = fixture('pfefferberg-audit/examples.json');
  const nav = fixture('pfefferberg-audit/context.json').contexts.find(
    (c) => c.kind === 'navigation',
  ).html;
  const selected = [['27910', '31353'], ['33698'], ['34298']];
  const roots = calendars.map((c) => c.url);
  const sources = pfefferbergRegistry.sources.map((s) => s.id);
  const locations = [
    'location:pfefferberg-theatersaal',
    'location:pfefferberg-glaspalast',
    'location:pfefferberg-theater',
  ];
  const escape = (s) =>
    s
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;');
  const card = (row) => {
    const [year, month, day] = row.localDate.split('-');
    return `<div class="event eventyear-${year} eventmonth-${Number(month)} eventday-${Number(day)} eventid-${row.productionId} ${row.literalClassLabels.map((l) => l.slug).join(' ')}" id="${row.id}" data-searchid="${row.productionId}"><a href="${escape(row.url)}"><h3>${escape(row.title)}</h3><p class="big time">${row.localTime}</p></a></div>`;
  };
  const listing = (index, members) => {
    const labels = new Map(
      members.flatMap((row) => row.literalClassLabels.map((l) => [l.slug.slice(9), l.display])),
    );
    return `<html><body><nav>${nav}</nav><main><h4>${calendars[index].heading}</h4><div class="content-calendar"><div class="month-switch" id="month-switch-2027-5"><a class="month-trigger" data-year="2027" data-month="5">Mai 2027</a></div></div><select>${[...labels].map(([value, label]) => `<option value="${escape(value)}">${escape(label)}</option>`).join('')}</select>${members.map(card).join('')}</main></body></html>`;
  };
  const detail = ({ fragments }) => {
    const bits = fragments.map((f) => f.html);
    const head = bits.filter((s) => /^<(?:link|script)\b/.test(s)).join('');
    const copy = `<div class="event-detail"><div>${bits.filter((s) => !/^<(?:link|script)\b/.test(s)).join('')}<p>Controlled offline detail envelope.</p></div></div>`;
    return `<html><head>${head}</head><body><main>${copy}${copy}</main></body></html>`;
  };
  const rows = selected.map((ids, i) =>
    ids.map((id) => calendars[i].cards.find((c) => c.occurrenceId === id)),
  );
  const graph = new Map(
    roots.flatMap((root, i) => [
      [root, listing(i, rows[i])],
      ...rows[i].map((r) => [r.url, detail(details.find((d) => d.url === r.url))]),
    ]),
  );
  const urls = [...graph.keys()];
  const special = rows[2][0];
  const digest = (text) => createHash('sha256').update(text).digest('hex');
  const statusConflict = 'cross-calendar-native-occurrence-conflict';
  const request = (label) => ({
    venue,
    bundle,
    runId: `run:pfefferberg-${label}`,
    scope,
    referenceTime,
  });
  const report = (label, data) => {
    assert.equal(containers(), baselineContainers);
    console.log(JSON.stringify({ venue, label, ...data }));
  };
  const transportOptions = (params, input, trace, failure) => ({
    ...fixtureOptions(params.runId, input, trace, {
      failure,
      now: () => Date.parse(referenceTime),
    }),
    recordedCaptureTime: () => referenceTime,
  });
  async function parity(
    label,
    {
      input = graph,
      expected = urls,
      failure,
      previousSources,
      requestedScope = scope,
      quarantined = !!failure,
    } = {},
  ) {
    const params = { ...request(label), scope: requestedScope };
    const trace = [],
      directTrace = [];
    const direct = await pfefferbergAdapter.collect(params, {
      transport: new SourceTransport(transportOptions(params, input, directTrace, failure)),
      clock: () => referenceTime,
      referenceTime,
      previousSources,
    });
    const { result, measurement } = await run({
      ...params,
      previousSources,
      fixture: transportOptions(params, input, trace, failure),
    });
    const json = JSON.stringify(result);
    assert.equal(
      json,
      JSON.stringify(direct),
      `${label}: Docker provider result differs from direct replay`,
    );
    assert.deepEqual(trace, directTrace);
    assert.deepEqual(
      trace,
      expected.map((url) => [url, 'application/json,text/html,text/plain;q=0.9']),
    );
    const starts = roots.map((root) => expected.indexOf(root));
    assert.deepEqual(
      result.sources.map((s) => s.requestCount),
      starts.map((start, i) => (starts[i + 1] ?? expected.length) - start),
    );
    assert.equal(measurement.requestCount, expected.length);
    assert.deepEqual(
      result.sources.map((s) => s.sourceId),
      sources,
    );
    assert.equal(result.disposition, quarantined ? 'quarantined' : 'accepted');
    assert.deepEqual(
      result.acceptedPartitions,
      quarantined ? [] : sources.map((sourceId) => ({ sourceId, partitionId: 'source-programme' })),
    );
    report(label, {
      disposition: result.disposition,
      sources: result.sources.map(({ sourceId, status, observations, requestCount }) => ({
        sourceId,
        status,
        rows: observations.length,
        requestCount,
      })),
      trace,
      resultHash: digest(json),
      ...measurement,
    });
    return result;
  }
  const populated = await parity('populated');
  const prior = new Map(populated.sources.map((s) => [s.sourceId, s]));
  const repeat = await parity('repeat', { previousSources: prior });
  const stable = (values) =>
    values.map(({ id, identity, payloadHash, firstSeenAt }) => [
      id,
      identity,
      payloadHash,
      firstSeenAt,
    ]);
  for (const [i, source] of repeat.sources.entries()) {
    assert.deepEqual(stable(source.observations), stable(populated.sources[i].observations));
    assert.deepEqual(
      source.observations.map((o) => o.identity.nativePerformanceId),
      selected[i].map((id) => `eventdate:${id}`),
    );
    for (const [j, row] of source.observations.entries()) {
      assert.equal(row.identity.sourceId, sources[i]);
      assert.deepEqual(row.facts.locationIds, [locations[i]]);
      assert.equal(row.eventUrl, rows[i][j].url);
      assert.deepEqual([...new Set(row.evidence.map((e) => e.url))], [roots[i], row.eventUrl]);
    }
  }

  // Apply the same explicit notice to both saved responsive copies of one selected occurrence.
  const cancelledUrl = rows[0][0].url;
  const cancelled = new Map(graph).set(
    cancelledUrl,
    graph.get(cancelledUrl).replaceAll('<h4', '<h3>+++ Abgesagt +++</h3><h4'),
  );
  const cancellationBaseline = await parity('cancellation-baseline', { input: cancelled });
  const cancellationPrior = new Map(cancellationBaseline.sources.map((s) => [s.sourceId, s]));
  const cancellationRetained = await parity('cancellation-retained', {
    input: cancelled,
    previousSources: cancellationPrior,
  });
  const cancelledRow = cancellationRetained.sources[0].observations[0];
  assert.equal(cancelledRow.identity.nativePerformanceId, 'eventdate:27910');
  assert.deepEqual(
    cancelledRow.facts.notices.map((n) => n.kind),
    ['cancellation'],
  );
  const cancellationLost = await parity('cancellation-lost', {
    previousSources: cancellationPrior,
    quarantined: true,
  });
  const afterLoss = cancellationLost.sources[0];
  assert.equal(afterLoss.status, 'partial');
  const samePerformance = afterLoss.observations.find(
    (row) => row.identity.nativePerformanceId === 'eventdate:27910',
  );
  assert.equal(samePerformance.id, cancelledRow.id);
  assert.deepEqual(samePerformance.facts.notices, []);
  const loss = afterLoss.diagnostics.find(
    (d) => d.code === 'normalized-critical-field-loss-review',
  );
  assert.deepEqual(loss.evidence, samePerformance.evidence);
  assert.deepEqual(
    cancellationLost.sources.slice(1).map((s) => s.status),
    ['success', 'success'],
  );

  const late = await parity('late-detail-503', {
    previousSources: prior,
    failure: special.url,
    expected: [...urls, special.url, special.url],
  });
  assert.deepEqual(
    late.sources.slice(0, 2).map((s) => s.status),
    ['success', 'success'],
  );
  assert(
    late.sources[2].diagnostics.some(
      (d) =>
        d.code === 'transport-http-503' &&
        d.evidence.some((e) => e.url === special.url && e.captureHash === digest('Controlled 503')),
    ),
  );

  const renumber = (id) => ({
    ...special,
    id: special.id.replace(/\d+$/, id),
    occurrenceId: id,
    url: special.url.replace(/\d+$/, id),
  });
  const duplicate = renumber('27910');
  const conflictGraph = new Map(graph);
  conflictGraph.delete(special.url);
  conflictGraph
    .set(roots[2], listing(2, [duplicate]))
    .set(duplicate.url, graph.get(special.url).replaceAll('34298', '27910'));
  const conflictUrls = [...conflictGraph.keys()];
  async function assertConflict(label, options) {
    const result = await parity(label, {
      input: conflictGraph,
      expected: conflictUrls,
      quarantined: true,
      ...options,
    });
    const reason = result.reasons.at(-1);
    assert.equal(reason.code, statusConflict);
    assert.deepEqual(
      reason.evidence,
      [
        [0, rows[0][0].id],
        [2, duplicate.id],
      ].map(([i, id]) => ({
        runId: request(label).runId,
        sourceId: sources[i],
        url: roots[i],
        captureHash: digest(conflictGraph.get(roots[i])),
        locator: `#${id} eventdate_id=27910`,
        excerpt: null,
      })),
    );
    assert.deepEqual(
      result.sources[2].diagnostics.find((d) => d.code === statusConflict).evidence,
      reason.evidence.slice(1),
    );
    return result;
  }
  const conflict = await assertConflict('conflict');
  assert.notEqual(conflict.sources[0].observations[0].id, conflict.sources[2].observations[0].id);
  const bounded = await assertConflict('out-of-scope-conflict', {
    requestedScope: { kind: 'date-bounded', from: '2026-11-13', to: '2026-11-13' },
    expected: [roots[0], roots[1], rows[1][0].url, roots[2]],
  });
  assert.deepEqual(
    bounded.sources.map((s) => s.observations.length),
    [0, 1, 0],
  );

  const changedGuest = (mutate) =>
    bundleAdapter(
      venue,
      `({ ...adapter, async collect(request, services) {
    const result = await adapter.collect(request, services);
    (${mutate.toString()})(result.sources, ${JSON.stringify(statusConflict)});
    return result;
  } })`,
    );
  async function reject(label, code, { input = graph, expected = urls, ...overrides } = {}) {
    const params = request(label);
    const trace = [];
    await assert.rejects(
      run({ ...params, fixture: transportOptions(params, input, trace), ...overrides }),
      { code },
    );
    assert.deepEqual(
      trace.map(([url]) => url),
      expected,
    );
    report(label, { code, physicalRequests: trace.length, removed: true });
  }
  await reject('guest-skips-cancellation-baseline', 'invalid-outcome', {
    previousSources: cancellationPrior,
    bundle: bundleAdapter(
      venue,
      `({ ...adapter, async collect(request, services) {
      const result = await adapter.collect(request, { ...services, previousSources: undefined });
      const row = result.sources[0].observations.find((o) => o.identity.nativePerformanceId === 'eventdate:27910');
      // A changed occurrence key must not hide a loss on the same native performance.
      row.identity.occurrenceKey += ':changed';
      return result;
    } })`,
    ),
  });
  await reject('guest-hides-conflict', 'invalid-outcome', {
    input: conflictGraph,
    expected: conflictUrls,
    bundle: changedGuest((sources, code) => {
      const last = sources[2];
      last.diagnostics = last.diagnostics.filter((d) => d.code !== code);
      last.status = 'success';
      last.scopeComplete = true;
      last.scopeEvidence = last.partitions[0].terminationEvidence;
      last.partitions[0].complete = true;
    }),
  });
  await reject('guest-forges-conflict-locator', 'invalid-outcome', {
    input: conflictGraph,
    expected: conflictUrls,
    bundle: changedGuest((sources, code) => {
      sources[2].diagnostics.find((d) => d.code === code).evidence[0].locator = 'eventdate_id=999';
    }),
  });
  await reject('swapped-priors', 'invalid-outcome', {
    previousSources: new Map([[sources[2], prior.get(sources[0])]]),
    expected: [],
  });
  await reject('wrong-calendar-detail', 'protocol', {
    expected: urls.slice(0, -1),
    bundle: bundleAdapter(
      venue,
      `({ ...adapter, collect(request, services) {
      return adapter.collect(request, { ...services, transport: {
        get(url, signal, budget, representation) {
          if (url === ${JSON.stringify(special.url)}) url = ${JSON.stringify(rows[0][0].url)};
          return services.transport.get(url, signal, budget, representation);
        },
      } });
    } })`,
    ),
  });
  await reject('wrong-calendar-attempt-count', 'invalid-outcome', {
    bundle: changedGuest((sources) => {
      sources[0].requestCount--;
      sources[2].requestCount++;
    }),
  });

  const over = new Map(graph);
  const additions = Array.from({ length: 129 - urls.length }, (_, i) =>
    renumber(String(80000 + i)),
  );
  over.set(roots[2], listing(2, [special, ...additions]));
  for (const row of additions)
    over.set(row.url, graph.get(special.url).replaceAll('34298', row.occurrenceId));
  await reject('shared-129th-get', 'request-cap', {
    input: over,
    expected: [...over.keys()].slice(0, 128),
  });
}
