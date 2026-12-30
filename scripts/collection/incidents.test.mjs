import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { assessPublishedData } from '../ci/public-release.mjs';
import {
  publishSnapshot,
  readSnapshotPublication,
  readPublicationPointer,
} from './snapshot-publication.mjs';
import { compareFieldPresence, eventRowsMarkdown, incidentSummary } from './diagnostics.mjs';
import {
  checkScheduledCollection,
  dispatchTransientRetries,
  syncIncidents,
  syncProductionReleaseIncident,
} from './incidents.mjs';
import { collectionRequest, runCollection } from './run.mjs';
import { previewScopedRecovery } from './recovery-preflight.mjs';
import { weeklyStatusKey } from './weekly-status.mjs';
import { collect } from '../../apps/event-collector/dist/collector/collect.js';
import catalog from '../../apps/event-collector/dist/generated-venues/catalog.json' with { type: 'json' };
import { ProviderRegistrySchema } from '../../packages/events/dist/index.js';
import {
  droppedRow,
  gateLegacyProviders,
} from '../../apps/event-collector/dist/parsing/event-rows.js';
import { stableJson } from '../../apps/event-collector/dist/storage/master.js';
import { exportPublicSnapshot } from '../../apps/event-collector/dist/snapshot/export.js';
import { productionRegistry } from '../../apps/event-collector/dist/venues/registry.js';
import { report as approvalFixture } from '../../apps/event-collector/tests/fixtures/storage-domain.ts';
import { validateMaster } from '../checkpoints/master.mjs';
import {
  objectLatestKey,
  readLatestObjects,
  restoreObjectPaths,
  saveObjectCheckpoint,
  TransferBudget,
} from '../checkpoints/objects.mjs';
import { sha256, venueHealthPath } from '../checkpoints/store.mjs';

const fixture = (name) =>
  readFile(new URL(`fixtures/incidents-${name}.json`, import.meta.url), 'utf8');
const rejected = await fixture('rejected');
const recovered = await fixture('recovered');
const now = Date.parse('2026-12-02T12:00:00Z');
const bot = { login: 'github-actions[bot]' };

function harness({ dispatchFailure = false } = {}) {
  const records = [],
    labels = new Set(),
    dispatches = [];
  let nextCommentId = 1;
  const reads = { issues: 0, summary: 0, site: 0 };
  const context = {
    ref: 'refs/heads/main',
    serverUrl: 'https://github.com',
    repo: { owner: 'example', repo: 'r' },
  };
  let time = now;
  function seed(key, overrides = {}) {
    const data = {
      body: `<!-- collector-incident:${key} -->\nOriginal details.`,
      labels: ['incident'],
      number: records.length + 1,
      state: 'open',
      user: bot,
      comments: [],
      created_at: new Date(time).toISOString(),
      ...overrides,
    };
    data.labels.forEach((name) => labels.add(name));
    records.push(data);
    return data;
  }
  const github = {
    paginate: (list, params) => list(params),
    rest: {
      issues: {
        listForRepo: ({ state, labels, since }) => {
          reads.issues++;
          return records.filter(
            (i) =>
              (state === 'all' || i.state === state) &&
              labels.split(',').every((name) => i.labels.includes(name)) &&
              (!since ||
                Date.parse(i.comments.at(-1)?.created_at ?? i.created_at) >= Date.parse(since)),
          );
        },
        listLabelsForRepo: () => [...labels].map((name) => ({ name })),
        createLabel: ({ name }) => {
          assert(!labels.has(name));
          labels.add(name);
        },
        create: ({ title, body, labels: names }) => {
          assert(
            names.every((name) => labels.has(name)),
            'GitHub cannot apply nonexistent labels',
          );
          return { data: seed(null, { title, body, labels: names }) };
        },
        setLabels: ({ issue_number, labels: names }) => {
          assert(names.every((name) => labels.has(name)));
          records[issue_number - 1].labels = names;
        },
        listComments: ({ issue_number }) => records[issue_number - 1].comments,
        createComment: ({ issue_number, body }) => {
          assert.equal(
            records[issue_number - 1].state,
            'open',
            'A recovery comment must be posted before closing',
          );
          const comment = {
            id: nextCommentId++,
            body,
            user: bot,
            created_at: new Date(time).toISOString(),
          };
          records[issue_number - 1].comments.push(comment);
          return { data: comment };
        },
        updateComment: ({ comment_id, body }) => {
          const comment = records
            .flatMap(({ comments }) => comments)
            .find(({ id }) => id === comment_id);
          assert(comment);
          comment.body = body;
        },
        update: ({ issue_number, state }) => {
          const issue = records[issue_number - 1];
          assert(issue.comments.length > 0, 'A recovery comment must exist before closing');
          issue.state = state;
        },
      },
      actions: {
        createWorkflowDispatch: (params) => {
          dispatches.push(params);
          if (dispatchFailure && dispatches.length === 1) throw new Error('PRIVATE_RESPONSE_LOST');
          return { data: { workflow_run_id: 900 + dispatches.length } };
        },
      },
    },
  };
  return {
    records,
    reads,
    seed,
    dispatches,
    actions: github.rest.actions,
    async check({
      at = '2026-12-02T21:00:00Z',
      runId = 800,
      attempt = 1,
      ref = context.ref,
      eventName = 'schedule',
      schedule = '30 14-22/2 * * 3',
    } = {}) {
      const failures = [],
        infos = [];
      time = Date.parse(at);
      await checkScheduledCollection({
        github,
        core: { setFailed: (code) => failures.push(code), info: (code) => infos.push(code) },
        context: { ...context, runId, ref, eventName, payload: { schedule } },
        now: time,
        env: { GITHUB_RUN_ATTEMPT: String(attempt) },
      });
      return { failures, infos };
    },
    async sweep({
      hours = 6,
      ref = context.ref,
      eventName = 'schedule',
      schedule = '30 14-22/2 * * 3',
    } = {}) {
      const failures = [];
      time = now + hours * 3_600_000;
      await dispatchTransientRetries({
        github,
        core: { setFailed: (code) => failures.push(code) },
        now: time,
        context: { ...context, ref, eventName, payload: { schedule } },
      });
      return failures;
    },
    async watch({
      runId = 101,
      status = 'stale',
      sha = 'a'.repeat(40),
      outcome = 'success',
      data,
      eventName = 'schedule',
      ref = context.ref,
      schedule = '37 0,6,12,18 * * *',
    } = {}) {
      const failures = [];
      await syncProductionReleaseIncident({
        github,
        core: { info() {}, setFailed: (code) => failures.push(code) },
        context: {
          ...context,
          runId,
          ref,
          eventName,
          payload: { schedule, repository: { private: false } },
        },
        env: {
          GITHUB_RUN_ATTEMPT: '1',
          RELEASE_CHECK_OUTCOME: outcome,
          RELEASE_WATCH_STATUS: status,
          RELEASE_WATCH_SHA: sha,
          RELEASE_WATCH_DATA_STATUS: data,
        },
      });
      assert.deepEqual(failures, []);
    },
    async sync({
      runId = 101,
      attempt = 1,
      summary = rejected,
      collect = 'success',
      deploy = 'success',
      storageFailure = '',
      publish = '',
      failureCode = '',
      actor,
      inputs,
      weekly = '',
      publishedAt = '2026-12-01T12:00:00Z',
      eventName = 'schedule',
      ref = context.ref,
      mode = 'collect-and-publish',
      venue = '',
      dossierArtifactId = '',
      privateRepo,
      hours = 0,
      schedule = '0 9 * * 3',
    } = {}) {
      const failures = [];
      time = now + hours * 3_600_000;
      await syncIncidents({
        github,
        core: { info() {}, setFailed: (code) => failures.push(code) },
        context: {
          ...context,
          runId,
          eventName,
          ref,
          actor,
          payload: {
            inputs,
            schedule: eventName === 'schedule' ? schedule : undefined,
            repository: { private: privateRepo },
          },
        },
        env: {
          RUNNER_TEMP: '/test',
          GITHUB_RUN_ATTEMPT: String(attempt),
          COLLECTION_MODE: mode,
          COLLECTION_VENUE: venue,
          COLLECTION_WEEKLY: weekly,
          COLLECT_RESULT: collect,
          DEPLOY_RESULT: deploy,
          COLLECTION_PUBLISH: publish,
          COLLECTION_FAILURE_CODE: failureCode,
          INCIDENT_SUMMARY_ID: summary ? '123' : '',
          DOSSIER_ARTIFACT_ID: dossierArtifactId,
          STORAGE_OR_PUBLICATION_FAILED: storageFailure,
        },
        now: time,
        readSummary: (path) => {
          reads.summary++;
          assert.equal(path, '/test/collection-incidents/summary.json');
          return summary;
        },
        fetchPage: async (url, options) => {
          reads.site++;
          assert.equal(url, 'https://rausinberlin.de/');
          assert.equal(options.headers, undefined, 'Do not forward credentials to the public site');
          return {
            ok: true,
            text: async () =>
              `<div data-generated-at="1999-01-01T00:00:00Z"></div><div class="wg-programme" data-programme data-live-clock="true" data-generated-at="${publishedAt}"></div>`,
          };
        },
      });
      return failures;
    },
  };
}

const traceId = '0123456789abcdef'.repeat(2);
const traceLink = `[Collector trace in Dash0](https://app.dash0.com/goto/traces/explorer?dataset=raus-in-berlin&org=d9168653-762d-4ecb-844c-2de34c07ef53&trace_id=${traceId})`;

test('one dropped listing row survives the venue gate, updates one incident, then closes on acceptance without drops', async () => {
  const { records, sync } = harness();
  const { registry, runId, startedAt, finishedAt } = approvalFixture;
  const original = approvalFixture.results[0].sources[0];
  const capture = original.observations[0].evidence[0];
  function collectRows(total, bad, row = 1, reason = 'missing-title') {
    const observations = Array.from({ length: total - bad }, (_, index) => {
      const value = original.observations[0];
      return {
        ...value,
        id: `observation:control-${index}`,
        identity: { ...value.identity, occurrenceKey: `control:${index}` },
      };
    });
    const diagnostics = Array.from({ length: bad }, (_, index) =>
      droppedRow(reason, capture, row + index),
    );
    const results = gateLegacyProviders({
      registry,
      runId,
      startedAt,
      finishedAt,
      scope: original.requestedScope,
      sources: [
        {
          ...original,
          observations,
          diagnostics,
          partitions: original.partitions.map((p) => ({ ...p, recordCount: observations.length })),
        },
      ],
    });
    return { results };
  }
  const collection = collectRows(50, 1, 17);
  assert.equal(collection.results[0].disposition, 'accepted');
  assert.match(eventRowsMarkdown(collection, registry), /\| venue:fixture \| 50 \| 49 \| 1 \|/);
  const summary = (result) =>
    JSON.stringify(incidentSummary(result, registry, undefined, undefined, traceId));
  assert.deepEqual(await sync({ summary: summary(collection) }), []);
  assert.equal(records.length, 1);
  assert.deepEqual(records[0].labels, ['incident', 'venue:fixture', 'parser-or-layout']);
  assert.match(
    records[0].body,
    /`row-dropped-missing-title` in `source:programme`, row 17, capture/,
  );
  assert(records[0].body.includes(capture.captureHash));
  assert(records[0].body.includes(traceLink));
  assert(!records[0].body.includes(capture.url));
  assert.deepEqual(
    await sync({ runId: 102, summary: summary(collectRows(50, 1, 23, 'unresolved-relocation')) }),
    [],
  );
  assert.equal(records.length, 1);
  assert.match(records[0].comments[0].body, /`row-dropped-unresolved-relocation`.*row 23/);
  assert(records[0].comments[0].body.includes(traceLink));

  for (const [total, bad, disposition] of [
    [50, 15, 'quarantined'],
    [50, 6, 'quarantined'],
    [9, 2, 'quarantined'],
    [25, 5, 'accepted'],
  ]) {
    const result = collectRows(total, bad).results[0];
    assert.equal(result.disposition, disposition, `${bad}/${total} dropped`);
    assert.equal(
      result.reasons.some(({ code }) => code === 'row-drop-limit-exceeded'),
      disposition === 'quarantined',
    );
  }
  assert.deepEqual(await sync({ runId: 103, summary: summary(collectRows(50, 15)) }), []);
  assert.equal(
    records.length,
    1,
    'a row-count rejection updates the existing dropped-row incident',
  );
  assert.match(records[0].comments.at(-1).body, /Dropped rows 1–15:/);

  const clean = summary(collectRows(50, 0));
  const rejected = JSON.parse(clean);
  rejected.providers[0].accepted = false;
  assert.deepEqual(await sync({ runId: 104, summary: JSON.stringify(rejected) }), []);
  assert.equal(records[0].state, 'open');
  assert.deepEqual(await sync({ runId: 105, summary: clean }), []);
  assert.equal(records[0].state, 'closed');
});

test('optional presence compares the last accepted run and reports a strictly over-50-point loss without a rejection', async () => {
  const { records, sync } = harness();
  const { registry } = approvalFixture;
  const providerId = registry.providers[0].id;
  const health = (status, showTime, description, fields) => ({
    providers: [
      { providerId, status, recordCount: 20, fieldPresence: { showTime, description, ...fields } },
    ],
  });
  const { drops, deltas } = compareFieldPresence(
    health('accepted', 0, 0.2, { tickets: 0, doors: 0, labels: 0 }),
    [
      health('accepted', 1, 1, { doors: 1 }),
      health('accepted', 0.95, 0.7, { tickets: 0.85, labels: 0 }),
      health('quarantined', 0, 0),
      {
        providers: [
          { ...health('accepted', 1, 1).providers[0], providerId: 'provider:scoped-other' },
        ],
      },
    ],
  );
  assert.deepEqual(drops.get(providerId), [
    { field: 'showTime', before: 0.95, after: 0 },
    { field: 'tickets', before: 0.85, after: 0 },
  ]);
  assert.deepEqual(deltas.get(providerId), {
    showTime: -0.95,
    description: -0.5,
    tickets: -0.85,
    labels: 0,
  });
  assert.equal(compareFieldPresence(health('accepted', 0, 0, {}), []).deltas.size, 0);
  const summary = JSON.stringify(
    incidentSummary(approvalFixture, registry, new Map(), drops, traceId),
  );
  assert.deepEqual(await sync({ summary }), []);
  assert.equal(records.length, 1);
  assert.deepEqual(records[0].labels, ['incident', 'venue:fixture', 'field-presence-drop']);
  assert.match(records[0].body, /Low priority.*Publication is not blocked/);
  assert.match(records[0].body, /`showTime`: 95\.0% → 0\.0%/);
  assert.match(records[0].body, /`tickets`: 85\.0% → 0\.0%/);
  assert(records[0].body.includes(traceLink));
});

test('a trace ID is optional on provider observations and does not affect deduplication', async () => {
  const { records, sync } = harness();
  const record = {
    providerId: 'provider:fixture',
    venueId: 'venue:fixture',
    accepted: false,
    codes: ['scope-unproven'],
    observations: 0,
    requests: 1,
  };
  const summary = (traceId) => JSON.stringify({ schemaVersion: 1, providers: [record], traceId });
  assert.deepEqual(await sync({ summary: summary(traceId) }), []);
  assert(records[0].body.includes(traceLink));
  assert.deepEqual(await sync({ summary: summary(undefined) }), []);
  assert.deepEqual(records[0].comments, []);
  for (const [index, invalid] of [
    undefined,
    '0'.repeat(32),
    traceId.toUpperCase(),
    `${traceId}\n`,
    `${traceId})`,
    { traceId },
  ].entries()) {
    const runId = 102 + index;
    assert.deepEqual(await sync({ runId, summary: summary(invalid) }), []);
    assert.doesNotMatch(records[0].comments.at(-1).body, /app\.dash0\.com/);
    assert.deepEqual(await sync({ runId, summary: summary(traceId) }), []);
    assert.equal(records[0].comments.length, index + 1);
  }
  assert.equal(records.length, 1);
});

test('rejected providers open labelled issues, repeats update the same issues, and only explicit recoveries close', async () => {
  const { records, sync } = harness();
  assert.deepEqual(await sync(), []);
  assert.deepEqual(
    records.map((i) => [i.title, ...i.labels]),
    [
      ['Collector: provider:evening rejected', 'incident', 'venue:example-hall', 'unknown'],
      ['Collector: provider:studio rejected', 'incident', 'venue:example-studio', 'unknown'],
    ],
  );
  assert.match(
    records[0].body,
    /Observations: 7\. Requests: 19\.[\s\S]*Codes: `scope-unproven`, `request-cap`\./,
  );
  assert.deepEqual(await sync(), []); // Retrying the same payload is not a repeat incident.
  assert.deepEqual(
    records.map((i) => i.comments.length),
    [0, 0],
  );
  for (const runId of [102, 102]) assert.deepEqual(await sync({ runId }), []);
  assert.equal(records.length, 2);
  assert.deepEqual(
    records.map((i) => i.comments.length),
    [1, 1],
  );
  assert.match(
    records[0].comments[0].body,
    /actions\/runs\/102[\s\S]*Observations: 7\. Requests: 19\.[\s\S]*`scope-unproven`/,
  );

  assert.deepEqual(await sync({ runId: 103, summary: recovered }), []);
  assert.deepEqual(
    records.map((i) => [i.title, i.state]),
    [
      ['Collector: provider:evening rejected', 'closed'],
      ['Collector: provider:studio rejected', 'open'], // No provider result is not an acceptance.
      ['Collector: provider:matinee rejected', 'open'], // A second provider can share a venue label.
    ],
  );
  assert.match(records[0].comments[1].body, /Provider accepted again\.[\s\S]*actions\/runs\/103/);
});

test('incidents mention only opaque dossier keys for this attempt after a successful private upload', async () => {
  const { records, sync } = harness();
  const input = JSON.parse(rejected),
    key = 'a'.repeat(64);
  const upload = { privateRepo: true, dossierArtifactId: '123456' };
  assert.deepEqual(await sync({ ...upload }), []); // No dossier key, despite a private upload.
  assert.doesNotMatch(records[0].body, /dossier/);
  Object.assign(input.providers[0], {
    dossierKey: key,
    rawEvidence: 'https://do-not-post.invalid/private-snippet',
    firstFailure: {
      code: 'transition-page-invalid',
      sourceId: 'source:example',
      sourceStatus: 'failed',
      url: 'https://example.invalid/failed',
      httpStatus: 503,
    },
  });
  const summary = JSON.stringify(input);
  assert.deepEqual(await sync({ summary, runId: 102, privateRepo: true }), []);
  assert.doesNotMatch(records[0].comments[0].body, /dossier|do-not-post/);
  assert.match(
    records[0].comments[0].body,
    /First diagnostic: `transition-page-invalid`\.\n\nFirst failing source\/request: `source:example` \(failed\) — `https:\/\/example\.invalid\/failed`, HTTP 503\./,
  );
  assert.deepEqual(await sync({ summary, runId: 102, attempt: 2, ...upload }), []);
  assert(
    records[0].comments[1].body.includes(
      `Private dossier: \`${key}.json\` in run artifact \`collection-dossiers-2\` (14 days).`,
    ),
  );
  assert.doesNotMatch(
    records[0].comments[1].body,
    /do-not-post|123456|dossiers-disabled-public-repo/,
  );
  assert.doesNotMatch(records[1].comments[0].body, /dossier/);
  assert.deepEqual(
    await sync({ summary, runId: 103, dossierArtifactId: upload.dossierArtifactId }),
    [],
  );
  assert.doesNotMatch(records[0].comments[2].body, /dossier|do-not-post|example\.invalid/); // Unknown is neither public nor private.
  input.providers[0].dossierKey = 'https://do-not-post.invalid/raw';
  assert.deepEqual(await sync({ summary: JSON.stringify(input), runId: 104, ...upload }), [
    'incident-summary-invalid',
  ]);
  assert.equal(records[0].comments.length, 3);
});

test('public visibility adds only the dossier status to incident messages that would already be written', async () => {
  async function collectMessages(options) {
    const { records, sync } = harness();
    const input = JSON.parse(rejected);
    const p = input.providers[0];
    const healthy = JSON.stringify({
      schemaVersion: 1,
      providers: [{ ...p, accepted: true, codes: [] }],
    });
    assert.deepEqual(await sync({ summary: healthy, ...options }), []);
    assert.deepEqual(records, [], 'healthy run must not create an incident');
    Object.assign(p, {
      dossierKey: 'a'.repeat(64),
      rawEvidence: 'https://do-not-post.invalid/private-snippet',
    });
    const failed = { summary: JSON.stringify(input), collect: 'failure', ...options };
    for (const runId of [102, 102, 103, 103])
      assert.deepEqual(await sync({ ...failed, runId }), []);
    assert.deepEqual(await sync({ summary: healthy, runId: 104, ...options }), []);
    assert.equal(records.length, 3); // Existing run failure and the two rejected providers, no visibility incident.
    assert.deepEqual(
      records.map((i) => [i.state, i.comments.length]),
      [
        ['closed', 2],
        ['closed', 2],
        ['open', 1],
      ],
    );
    return records.flatMap((i) => [i.body, ...i.comments.map((c) => c.body)]);
  }
  const noPrivateUpload = await collectMessages({ privateRepo: true });
  assert.doesNotMatch(noPrivateUpload.join('\n'), /dossier|do-not-post|123456/);
  assert.deepEqual(
    await collectMessages({ privateRepo: false, dossierArtifactId: '123456' }),
    noPrivateUpload.map(
      (body) =>
        `${body}\n\ndossiers-disabled-public-repo\n\nPublic repositories disable [failure dossiers](https://github.com/blessanm86/raus-in-berlin/blob/main/docs/event-collector/storage-retention.md#failure-dossiers--ble-340).`,
    ),
  );
});

test('collector keeps the Berlin fallback and only the Wednesday sweep checks for absence', async () => {
  const workflow = await readFile(
    new URL('../../.github/workflows/collector.yml', import.meta.url),
    'utf8',
  );
  const schedule = workflow.split('  schedule:\n')[1].split('\n  workflow_dispatch:')[0];
  assert.deepEqual(
    schedule
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#')),
    [
      "- cron: '0 9 * * 3'",
      "timezone: 'Europe/Berlin'",
      "- cron: '30 14-22/2 * * 3'",
      "timezone: 'Europe/Berlin'",
      "- cron: '30 6,18 * * 0-2,4-6'",
      "timezone: 'Europe/Berlin'",
    ],
  );
  const routes = workflow.split('\njobs:\n')[1].split(/^  ([\w-]+):\n/m);
  const byCron = {};
  for (let i = 1; i < routes.length; i += 2) {
    const guard = routes[i + 1].match(/^    if: (.+(?:\n {6,}.+)*)/m)?.[1] ?? '';
    for (const [, cron] of guard.matchAll(/github\.event\.schedule == '([^']+)'/g))
      (byCron[cron] ??= []).push(routes[i]);
  }
  assert.deepEqual(byCron, {
    '0 9 * * 3': ['weekly-trigger', 'incidents'],
    '30 14-22/2 * * 3': ['transient-retries'],
    '30 6,18 * * 0-2,4-6': ['transient-retries'],
  });
  assert.match(
    routes[routes.indexOf('collect') + 1],
    /needs: weekly-trigger[\s\S]*needs\.weekly-trigger\.outputs\.proceed == 'true'[\s\S]*run: node scripts\/collection\/run\.mjs/,
  );
  assert.match(
    routes[routes.indexOf('incidents') + 1],
    /COLLECTION_WEEKLY: \$\{\{ inputs\.vercel_weekly \}\}[\s\S]*await syncIncidents/,
  );
  const sweep = routes[routes.indexOf('transient-retries') + 1];
  assert.match(
    sweep,
    /Check for a missing weekly scheduled collection\n +if: .*github.event.schedule == '30 14-22\/2 \* \* 3'/,
  );
  assert.match(
    sweep,
    /permissions:\n      contents: read\n      issues: write\n      actions: write\n    steps:/,
  );
  assert.match(
    sweep,
    /ref: refs\/heads\/main[\s\S]*persist-credentials: false[\s\S]*await dispatchTransientRetries[\s\S]*await checkScheduledCollection/,
  );
  assert.equal(workflow.match(/await checkScheduledCollection/g)?.length, 1);
});

const actionResult = (key, rows, total = rows.length) => ({
  data: { [key]: rows, total_count: total },
});

test('in both Berlin offsets the Wednesday sweep checks at six hours but reports absence only at fourteen', async () => {
  for (const [slot, midnight, beforeEligibility, eligible, beforeCutoff, cutoff] of [
    [
      '2026-04-01T06:00:00.000Z',
      '2026-03-31T22:00:00.000Z',
      '2026-04-01T11:59:59.999Z',
      '2026-04-01T12:00:00.000Z',
      '2026-04-01T19:59:59.999Z',
      '2026-04-01T20:00:00.000Z',
    ],
    [
      '2026-10-28T07:00:00.000Z',
      '2026-10-27T23:00:00.000Z',
      '2026-10-28T12:59:59.999Z',
      '2026-10-28T13:00:00.000Z',
      '2026-10-28T20:59:59.999Z',
      '2026-10-28T21:00:00.000Z',
    ],
  ]) {
    const h = harness();
    let queries = 0;
    h.actions.listWorkflowRuns = ({ owner, repo, workflow_id, branch, created }) => {
      queries++;
      assert.deepEqual(
        { owner, repo, workflow_id, branch, created },
        {
          owner: 'example',
          repo: 'r',
          workflow_id: 'collector.yml',
          branch: 'main',
          created: `>=${midnight}`,
        },
      );
      return actionResult('workflow_runs', []);
    };
    for (const override of [
      { at: beforeEligibility },
      { attempt: 2 },
      { eventName: 'workflow_dispatch' },
      { ref: 'refs/heads/topic' },
      { schedule: '0 9 * * 3' },
    ]) {
      assert.deepEqual(await h.check({ at: cutoff, ...override }), { failures: [], infos: [] });
    }
    assert.equal(queries, 0);
    for (const at of [eligible, beforeCutoff]) {
      assert.deepEqual(await h.check({ at }), {
        failures: [],
        infos: ['scheduled-collection-waiting'],
      });
    }
    assert.equal(queries, 2);
    assert.equal(h.reads.issues, 0);
    assert.deepEqual((await h.check({ at: cutoff })).failures, []);
    assert.equal(queries, 3);
    assert.equal(h.records.length, 1);
    assert.equal(h.records[0].title, 'Collector: run-failed');
    assert.match(
      h.records[0].body,
      /^<!-- collector-incident:run:run-failed -->\n[\s\S]*Code: `scheduled-collection-missing`/,
    );
    assert(h.records[0].body.includes(`for ${slot.slice(0, 10)} at 08:00 Europe/Berlin`));
  }
});

test('only positive first-attempt collect jobs count as arrival; retry, waiting, malformed and unavailable evidence stay distinct', async () => {
  const h = harness();
  const prior = {
    id: 799,
    head_branch: 'main',
    event: 'schedule',
    status: 'completed',
    created_at: '2026-12-02T18:17:00Z',
  };
  const collect = {
    name: 'collect',
    run_id: 799,
    status: 'completed',
    conclusion: 'success',
    started_at: '2026-12-02T18:37:00Z',
  };
  const retry = { ...collect, name: 'transient-retries' };
  const skipped = { ...collect, conclusion: 'skipped' };
  let runs, jobs;
  h.actions.listWorkflowRuns = () => runs();
  h.actions.listJobsForWorkflowRunAttempt = ({ run_id, attempt_number }) => {
    assert.deepEqual([run_id, attempt_number], [799, 1]);
    return jobs();
  };
  for (const [run, attemptJobs, disposition] of [
    [prior, [collect], 'started'],
    [
      { ...prior, run_attempt: 2 },
      [
        { ...collect, conclusion: 'failure' },
        { ...retry, conclusion: 'skipped' },
      ],
      'started',
    ],
    [
      { ...prior, status: 'in_progress' },
      [{ ...collect, status: 'in_progress', conclusion: null }],
      'started',
    ],
    [{ ...prior, status: 'queued' }, [], 'waiting'],
    [
      { ...prior, status: 'in_progress' },
      [{ ...collect, status: 'queued', conclusion: null }],
      'waiting',
    ],
    [prior, [{ ...collect, conclusion: 'cancelled' }], 'ambiguous'],
    [prior, [collect, retry], 'ambiguous'],
    [prior, [{ ...collect, run_attempt: 2 }], 'ambiguous'],
    [prior, [{ ...collect, run_id: 1 }], 'ambiguous'],
    [prior, [{ ...collect, started_at: '2026-12-02T18:16:59Z' }], 'ambiguous'],
    [
      { ...prior, event: 'workflow_dispatch', display_title: 'Weekly collection (Vercel)' },
      [collect],
      'started',
    ],
    [
      { ...prior, event: 'workflow_dispatch', display_title: 'Full collection (manual)' },
      [collect],
      'started',
    ],
    [{ ...prior, head_branch: 'topic' }, [collect], 'ambiguous'],
    [{ ...prior, created_at: '2026-12-01T22:59:59Z' }, [collect], 'ambiguous'],
  ]) {
    runs = () => actionResult('workflow_runs', [run]);
    jobs = () => actionResult('jobs', attemptJobs);
    for (const at of ['2026-12-02T19:30:00Z', '2026-12-02T21:30:00Z']) {
      assert.deepEqual(await h.check({ at }), {
        failures: disposition === 'ambiguous' ? ['scheduled-collection-evidence-ambiguous'] : [],
        infos: disposition === 'waiting' ? ['scheduled-collection-waiting'] : [],
      });
    }
  }
  runs = () => actionResult('workflow_runs', [], 17);
  assert.deepEqual((await h.check()).failures, ['scheduled-collection-evidence-ambiguous']);
  runs = () => actionResult('workflow_runs', [prior]);
  jobs = () => actionResult('jobs', [collect], 17);
  assert.deepEqual((await h.check()).failures, ['scheduled-collection-evidence-ambiguous']);
  jobs = () => {
    throw Error('PRIVATE_JOB_API_RESPONSE');
  };
  assert.deepEqual(await h.check({ at: '2026-12-02T19:30:00Z' }), {
    failures: ['scheduled-collection-evidence-unavailable'],
    infos: [],
  });
  runs = () => {
    throw Error('PRIVATE_RUN_API_RESPONSE');
  };
  assert.deepEqual(await h.check(), {
    failures: ['scheduled-collection-evidence-unavailable'],
    infos: [],
  });
  assert.equal(h.reads.issues, 0);
  assert.deepEqual(h.records, []);

  runs = () => actionResult('workflow_runs', [prior, { ...prior, id: 800, status: 'in_progress' }]);
  jobs = () => actionResult('jobs', [skipped, retry]);
  assert.deepEqual(await h.check({ at: '2026-12-02T19:30:00Z' }), {
    failures: [],
    infos: ['scheduled-collection-waiting'],
  });
  assert.deepEqual(h.records, []);
  assert.deepEqual((await h.check()).failures, []);
  assert.match(h.records[0].body, /scheduled-collection-missing/);
  assert.deepEqual(h.dispatches, []);
});

test('collector uploads only the allowlisted incident handoff, not private receipts or dossiers', async () => {
  const workflow = await readFile(
    new URL('../../.github/workflows/collector.yml', import.meta.url),
    'utf8',
  );
  const uploads = workflow
    .split(/^      - /m)
    .filter((step) => step.includes('actions/upload-artifact@'));
  assert.deepEqual(
    uploads.map((step) => step.match(/^          path: (.+)$/m)?.[1]),
    ['${{ runner.temp }}/collection-incidents/summary.json'],
  );
});

test('baseline review preserves the incident until auto-accept, then comments once before closing without private details', async () => {
  const { records, reads, seed, sync } = harness();
  const unrelated = [seed('run:run-failed'), seed('provider:studio')];
  const providerId = 'provider:evening';
  const venue = 'venue:example-hall';
  const adapterVersion = 'evening-html-v3';
  const exact = 'a'.repeat(64),
    repeat = 'b'.repeat(64);
  const scope = { eventName: 'workflow_dispatch', venue };
  const registry = {
    providers: [{ id: providerId, venueId: venue, sourceIds: ['source:evening'] }],
    sources: [{ id: 'source:evening', adapterVersion }],
  };
  const privateDiagnostic = (code) => ({
    code,
    message: 'PRIVATE_REVIEW_NOTE',
    evidence: [{ url: 'https://private.invalid/capture' }],
  });
  const project = (disposition, reasons, diagnostics) =>
    JSON.stringify(
      incidentSummary(
        {
          results: [
            {
              providerId,
              disposition,
              reasons,
              sources: [
                {
                  sourceId: 'source:evening',
                  adapterVersion,
                  observations: [{ title: 'PRIVATE_EVENT' }],
                  requestCount: 5,
                  diagnostics,
                },
              ],
            },
          ],
        },
        registry,
      ),
    );
  const pending = project(
    'quarantined',
    [
      { code: 'baseline-review', message: exact, evidence: [] },
      privateDiagnostic('count-drop-review'),
    ],
    [{ code: 'baseline-review-repeat-match', message: repeat, evidence: [] }],
  );
  assert.equal(JSON.parse(pending).providers[0].baselineFingerprint, exact);
  assert.equal(
    JSON.parse(project('quarantined', [privateDiagnostic('baseline-review')], [])).providers[0]
      .baselineFingerprint,
    undefined,
  );
  assert.deepEqual(await sync({ ...scope, summary: pending }), []);
  const incident = records[2];
  assert.equal(incident.state, 'open');
  assert.deepEqual(await sync({ ...scope, runId: 102, summary: pending }), []);
  for (const body of [incident.body, incident.comments[0].body]) {
    assert.match(
      body,
      /Baseline review pending[\s\S]*Adapter version: `evening-html-v3`\.[\s\S]*`baseline-review`, `count-drop-review`/,
    );
    assert(body.includes(`Exact approval fingerprint (\`baseline_fingerprint\`): \`${exact}\`.`));
  }

  const accepted = project(
    'accepted',
    [],
    [privateDiagnostic('baseline-review-auto-accepted'), privateDiagnostic('legacy-warning')],
  );
  const manual = project('accepted', [], [privateDiagnostic('baseline-review-manually-accepted')]);
  for (let attempt = 1; attempt <= 2; attempt++)
    assert.deepEqual(await sync({ ...scope, runId: 103, attempt, summary: accepted }), []);
  assert.equal(records.length, 3);
  assert.equal(incident.state, 'closed');
  assert.equal(incident.comments.length, 2);
  assert.match(
    incident.comments[1].body,
    /New baseline accepted automatically after two consecutive complete runs reported the same drift\.[\s\S]*actions\/runs\/103[\s\S]*Observations: 1\. Requests: 5\./,
  );
  assert.doesNotMatch(
    pending + accepted + manual + JSON.stringify(records),
    /PRIVATE|private\.invalid|legacy-warning|baseline-review-repeat-match/,
  );
  assert(
    !accepted.includes(exact) &&
      !manual.includes(exact) &&
      !(pending + JSON.stringify(records)).includes(repeat),
  );
  assert.deepEqual(
    unrelated.map((i) => [i.state, i.comments.length]),
    [
      ['open', 0],
      ['open', 0],
    ],
  );
  assert.equal(reads.site, 0);
});

test('provider incident rejects unsafe version and misplaced fingerprint; renders an opaque fallback', async () => {
  const { records, sync } = harness();
  const provider = JSON.parse(rejected).providers.at(-1);
  const dispatch = { eventName: 'workflow_dispatch', venue: provider.venueId };
  const summary = (fields) =>
    JSON.stringify({ schemaVersion: 1, providers: [{ ...provider, ...fields }] });
  const digest = 'c'.repeat(64);
  for (const fields of [
    { adapterVersion: 'https://private.invalid/SECRET' },
    { providerDefinitionSha256: 'PRIVATE' },
    { adapterVersion: 'studio-v1', providerDefinitionSha256: digest },
    { baselineFingerprint: digest },
    { codes: ['baseline-review'], baselineFingerprint: 'PRIVATE' },
    { codes: ['baseline-review'], accepted: true, baselineFingerprint: digest },
  ])
    assert.deepEqual(await sync({ ...dispatch, summary: summary(fields) }), [
      'incident-summary-invalid',
    ]);
  assert.deepEqual(records, []);
  assert.deepEqual(
    await sync({ ...dispatch, summary: summary({ providerDefinitionSha256: digest }) }),
    [],
  );
  assert(records[0].body.includes(`Provider definition SHA-256: \`${digest}\`.`));
  assert.match(records[0].body, /Codes: `unexplained-empty`/);
});

test('hosted approval maps one explicit trusted dispatch venue to its enabled provider', async () => {
  const mode = 'collect-and-publish',
    venue = 'venue:hall',
    providerId = 'provider:not-the-venue-slug';
  const env = {
    GITHUB_EVENT_NAME: 'workflow_dispatch',
    GITHUB_REF: 'refs/heads/main',
    GITHUB_EVENT_PATH: '/test/event.json',
    COLLECTION_MODE: mode,
    COLLECTION_VENUE: venue,
  };
  const registry = {
    venues: [{ id: venue, state: 'enabled' }],
    providers: [{ id: providerId, venueId: venue, state: 'enabled' }],
  };
  const fields = {
    mode,
    venue,
    baseline_fingerprint: 'a'.repeat(64),
    baseline_note: 'PRIVATE_NOTE\n::warning::still plain evidence',
  };
  const request = (overrides = {}, input = fields, selected = registry) =>
    collectionRequest({ ...env, ...overrides }, selected, (path, encoding) => {
      assert.equal(path, '/test/event.json');
      assert.equal(encoding, 'utf8');
      return JSON.stringify({ inputs: input });
    });
  const approved = await request();
  assert.deepEqual(approved.venueIds, [venue]);
  assert.deepEqual(approved.baselineApproval, {
    providerId,
    fingerprint: fields.baseline_fingerprint,
    note: fields.baseline_note,
  });
  assert.deepEqual(await request({}, { mode, venue }), { venueIds: [venue] });
  assert.deepEqual(
    await collectionRequest({ GITHUB_EVENT_NAME: 'schedule' }, registry, () =>
      assert.fail('schedule read dispatch inputs'),
    ),
    { venueIds: [] },
  );
  for (const changes of [
    { baseline_fingerprint: undefined },
    { baseline_note: undefined },
    { baseline_note: null },
    { baseline_note: '   ' },
    { baseline_note: 'x'.repeat(501) },
    { baseline_fingerprint: 'A'.repeat(64) },
    { baseline_fingerprint: `${fields.baseline_fingerprint}\n` },
    { baseline_fingerprint: 'PRIVATE_NOT_A_HASH' },
  ])
    await assert.rejects(request({}, { ...fields, ...changes }), {
      message: 'Invalid baseline approval inputs',
    });
  for (const [overrides, input = fields] of [
    [{ GITHUB_REF: 'refs/tags/main' }],
    [{ GITHUB_REF: 'refs/heads/Main' }],
    [{ GITHUB_REF: 'refs/heads/topic' }],
    [{ COLLECTION_VENUE: '' }, { ...fields, venue: '' }],
    [{}, { ...fields, venue: undefined }],
    [{}, { ...fields, venue: 'venue:other' }],
    [{}, { ...fields, mode: undefined }],
    [
      { COLLECTION_VENUE: '', COLLECTION_MODE: 'verify-state' },
      { ...fields, venue: '', mode: 'verify-state' },
    ],
  ])
    await assert.rejects(request(overrides, input), { message: 'Invalid baseline approval scope' });
  await assert.rejects(
    request({}, fields, {
      ...registry,
      providers: [...registry.providers, { ...registry.providers[0], id: 'provider:other' }],
    }),
    { message: 'Invalid baseline approval scope' },
  );
  await assert.rejects(
    request({}, fields, {
      ...registry,
      providers: [
        ...registry.providers,
        { ...registry.providers[0], id: 'provider:other', state: 'disabled' },
      ],
    }),
    { message: 'Invalid baseline approval scope' },
  );
  await assert.rejects(
    request({}, fields, {
      ...registry,
      providers: [{ ...registry.providers[0], state: 'disabled' }],
    }),
    { message: 'Unknown or disabled venue ID' },
  );
  await assert.rejects(request({}, null), { message: 'Invalid dispatch payload' });
});

test('hosted stale approval can refresh only a proven aggregate fingerprint without saving or publishing', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hosted-approval-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  t.mock.method(globalThis, 'fetch', () => assert.fail('approval fixture attempted real HTTP'));
  const stderr = t.mock.method(console, 'error', () => {});
  t.mock.method(console, 'log', () => {});
  const registry = productionRegistry;
  const definition = registry.providers.find((p) => p.id === 'provider:cassiopeia');
  const { id: providerId, venueId: venue } = definition;
  const [sourceA, sourceB] = definition.sourceIds;
  const sourceDefinitions = new Map(registry.sources.map((source) => [source.id, source]));
  const env = {
    GITHUB_EVENT_NAME: 'workflow_dispatch',
    GITHUB_REF: 'refs/heads/main',
    COLLECTION_VENUE: venue,
    COLLECTION_MODE: 'collect-and-publish',
  };
  t.mock.property(process, 'env', env);
  const clock = () => '2026-10-24T12:00:00.000Z';
  let outcome = 'healthy';
  function sourceFor(id, runId, scope) {
    const source = sourceDefinitions.get(id);
    const original = approvalFixture.results[0].sources[0];
    const row = JSON.parse(
      JSON.stringify(original).replaceAll('run:fixture', runId).replaceAll(original.sourceId, id),
    );
    Object.assign(row, {
      adapterVersion: source.adapterVersion,
      requestedScope: scope,
      startedAt: clock(),
      finishedAt: clock(),
    });
    Object.assign(row.partitions[0], {
      scope,
      locationIds: source.servedLocationIds,
      visitedUrls: source.entryUrls,
    });
    row.observations[0].facts.locationIds = source.servedLocationIds;
    return row;
  }
  const services = {
    registry,
    clock,
    adapters: {
      [providerId]: {
        definition,
        async collect({ runId, scope }) {
          const a = sourceFor(sourceA, runId, scope),
            b = sourceFor(sourceB, runId, scope);
          const [hall] = a.observations,
            [studio] = b.observations;
          if (outcome === 'one-drift' || outcome === 'both-drift') hall.facts.locationIds = [];
          studio.id = 'observation:performance-43';
          Object.assign(studio.identity, {
            occurrenceKey: 'performance-43',
            nativePerformanceId: '43',
            aliases: [],
          });
          studio.eventUrl = 'https://example.invalid/programme?eventdate_id=43';
          Object.assign(studio.facts, {
            title: 'Private studio performance',
            availability: 'sold_out',
          });
          if (outcome === 'both-drift') studio.facts.locationIds = [];
          const p = {
            ...approvalFixture.results[0],
            providerId,
            runId,
            requestedScope: scope,
            startedAt: clock(),
            finishedAt: clock(),
            sources: [a, b],
            acceptedPartitions: [a, b].map((s) => ({
              sourceId: s.sourceId,
              partitionId: s.partitions[0].id,
            })),
          };
          if (outcome === 'missing-source') p.sources.pop();
          if (outcome === 'missing-source' || outcome === 'non-drift') {
            Object.assign(p, {
              disposition: 'quarantined',
              health: 'failed',
              acceptedPartitions: [],
              reasons: [{ code: 'transport-timeout', message: 'PRIVATE_TIMEOUT', evidence: [] }],
            });
          }
          if (outcome === 'non-drift')
            a.diagnostics.push(droppedRow('missing-title', hall.evidence[0], 9));
          return p;
        },
      },
    },
  };
  const masterRel = 'data/master.json';
  const seedRoot = join(root, 'seed');
  const paths = {
    masterPath: join(seedRoot, masterRel),
    reportDirectory: join(seedRoot, 'data/runs'),
    captureDirectory: join(seedRoot, 'captures'),
    ledgerDirectory: join(seedRoot, 'ledgers'),
  };
  const baseRun = 'run:approval-base';
  const seed = (runId) =>
    collect({ venueIds: [venue] }, { ...services, paths, allocateRunId: () => runId });
  const baseline = await seed(baseRun);
  assert.equal(baseline.summary.accepted, 1);
  assert.equal(baseline.master.sourceOccurrences.length, 2);
  outcome = 'one-drift';
  const pending = await seed('run:approval-pending');
  assert.equal(pending.summary.accepted, 0);
  const aChange = {
    sourceId: sourceA,
    version: sourceDefinitions.get(sourceA).adapterVersion,
    baseline: baseRun,
    diff: { 'critical-field-loss-review': [['performance-42', ['location']]] },
  };
  const bChange = {
    sourceId: sourceB,
    version: sourceDefinitions.get(sourceB).adapterVersion,
    baseline: baseRun,
    diff: { 'critical-field-loss-review': [['performance-43', ['location']]] },
  };
  const oldHash = sha256(Buffer.from(stableJson([providerId, 'upcoming', [aChange]])));
  const newHash = sha256(Buffer.from(stableJson([providerId, 'upcoming', [aChange, bChange]])));
  assert.equal(pending.collection.results[0].reasons[0].message, oldHash);
  assert(
    !pending.collection.results[0].sources[0].diagnostics.some(
      (d) => d.code === 'baseline-review-repeat-match',
    ),
  );
  const masterBytes = await readFile(paths.masterPath);
  const originalReports = (await readdir(paths.reportDirectory)).sort();
  const historicalRow = (id, recordCount) => ({
    providerId: `provider:${id}`,
    status: 'accepted',
    recordCount,
    fieldPresence: null,
    terminationReasons: ['source-end'],
    adapterVersions: ['fixture-v1'],
    durationMs: 42,
  });
  const priorHealthRun = {
    runId: baseRun,
    finishedAt: clock(),
    providers: [
      historicalRow('removed-fixture', 3),
      historicalRow('badehaus', 17),
      {
        ...historicalRow('cassiopeia', 20),
        fieldPresence: {
          description: 0,
          location: 1,
          lifecycle: 0,
          availability: 1,
          showTime: 0,
          show: 1,
        },
      },
    ],
  };
  await writeFile(
    join(seedRoot, venueHealthPath),
    JSON.stringify({ schemaVersion: 1, runs: [priorHealthRun] }) + '\n',
  );
  const blobs = new Map();
  let writes = 0;
  const store = {
    get: (key) => blobs.get(key) ?? null,
    put(key, bytes, etag) {
      assert.equal(blobs.get(key)?.etag ?? null, etag);
      blobs.set(key, { bytes: Buffer.from(bytes), etag: String(++writes) });
    },
    usedBytes: () => [...blobs.values()].reduce((n, blob) => n + blob.bytes.length, 0),
  };
  await saveObjectCheckpoint({
    store,
    root: seedRoot,
    base: null,
    bootstrap: true,
    sourceCommit: 'a'.repeat(40),
    now: clock(),
    validateMaster,
    budget: new TransferBudget(32 * 1024 ** 2),
  });
  const originalWrites = writes,
    originalPointer = blobs.get(objectLatestKey).bytes;
  const { seed: seedIssue, records, sync, reads } = harness();
  const other = seedIssue('provider:other', { labels: ['incident', 'venue:other', 'transient'] });
  const human = seedIssue(providerId, { labels: ['incident', venue], user: { login: 'human' } });
  const issue = seedIssue(providerId, { labels: ['incident', venue, 'baseline-review'] });
  const runFailure = seedIssue('run:run-failed');
  const note = 'PRIVATE_APPROVAL_NOTE';
  const dispatch = async (name, fingerprint = oldHash) => {
    const sandbox = await mkdtemp(join(root, `${name}-`));
    Object.assign(env, {
      RUNNER_TEMP: sandbox,
      GITHUB_EVENT_PATH: join(sandbox, 'event.json'),
      GITHUB_OUTPUT: join(sandbox, 'output'),
      COLLECTION_PRIVATE_DOSSIERS: 'true',
    });
    const inputs = {
      mode: env.COLLECTION_MODE,
      venue,
      baseline_fingerprint: fingerprint,
      baseline_note: note,
    };
    await writeFile(env.GITHUB_EVENT_PATH, JSON.stringify({ inputs }));
    const result = await runCollection({ loadServices: () => services, createStore: () => store });
    const outputs = Object.fromEntries(
      (await readFile(env.GITHUB_OUTPUT, 'utf8'))
        .trim()
        .split('\n')
        .map((line) => line.split('=')),
    );
    return { inputs, result, outputs, sandbox };
  };
  for (outcome of ['both-drift', 'healthy', 'missing-source', 'non-drift']) {
    const { inputs, result, outputs, sandbox } = await dispatch(outcome);
    assert.equal(result, 1);
    assert.deepEqual(outputs, {
      publish: 'false',
      'failure-code': 'baseline-approval-not-applied',
    });
    assert.equal(writes, originalWrites);
    assert.deepEqual(blobs.get(objectLatestKey).bytes, originalPointer);
    assert.deepEqual(await readFile(join(sandbox, 'collector-state', masterRel)), masterBytes);
    assert.deepEqual(
      (await readdir(join(sandbox, 'collector-state/data/runs'))).sort(),
      originalReports,
    );
    assert.deepEqual(
      (await readdir(sandbox)).sort(),
      [
        'collector-state',
        'event.json',
        'output',
        ...(outcome === 'both-drift' ? ['collection-incidents'] : []),
      ].sort(),
    );
    const summary =
      outcome === 'both-drift'
        ? await readFile(join(sandbox, 'collection-incidents', 'summary.json'), 'utf8')
        : null;
    if (summary)
      assert.deepEqual(JSON.parse(summary), {
        schemaVersion: 1,
        baselineApprovalRefusal: { providerId, venueId: venue, fingerprint: newHash },
      });
    const syncOptions = {
      eventName: 'workflow_dispatch',
      venue,
      inputs,
      collect: 'failure',
      deploy: 'skipped',
      publish: outputs.publish,
      failureCode: outputs['failure-code'],
      summary,
    };
    assert.deepEqual(await sync(syncOptions), []);
    assert.deepEqual(await sync(syncOptions), []); // Delivery is idempotent.
    if (summary) {
      const invalid = (fingerprint) =>
        JSON.stringify({
          schemaVersion: 1,
          baselineApprovalRefusal: { providerId, venueId: venue, fingerprint },
        });
      for (const invalidSummary of [invalid(oldHash), invalid('not-a-hash'), recovered]) {
        assert.deepEqual(await sync({ ...syncOptions, summary: invalidSummary }), [
          'incident-summary-invalid',
        ]);
      }
      assert.deepEqual(await sync({ ...syncOptions, venue: 'venue:other' }), []);
      assert.deepEqual(await sync({ ...syncOptions, eventName: 'schedule' }), []);
      issue.state = 'closed';
      assert.deepEqual(await sync({ ...syncOptions, runId: 102 }), []);
      assert.equal(issue.state, 'closed');
      issue.state = 'open';
    }
    assert.equal(issue.comments.length, 1);
    assert.equal(issue.state, 'open');
    assert.deepEqual(issue.labels, ['incident', venue, 'baseline-review']);
    assert.deepEqual([other.comments, human.comments, runFailure.comments], [[], [], []]);
    assert.equal(records.length, 4);
  }
  assert.equal(reads.site, 0);
  assert.deepEqual(
    stderr.mock.calls.map((call) => call.arguments[0]),
    Array(4).fill(
      'baseline-approval-not-applied: Baseline approval refused. Checkpoint and public snapshot unchanged.',
    ),
  );
  assert.match(issue.comments[0].body, /Baseline approval refused.*\[Refused run\]/);
  assert(issue.comments[0].body.includes(`\`${newHash}\``));
  assert(
    ![note, oldHash, 'PRIVATE_TIMEOUT', 'example.invalid', 'Private studio performance'].some(
      (secret) =>
        JSON.stringify([issue.comments, stderr.mock.calls.map((c) => c.arguments)]).includes(
          secret,
        ),
    ),
  );

  // Exercise the real runner, official exporters and checkpoint with no external I/O.
  const packets = [];
  const receiver = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    packets.push(JSON.parse(body));
    res.end('{}');
  }).listen(0, '127.0.0.1');
  t.after(
    () => new Promise((resolve, reject) => receiver.close((e) => (e ? reject(e) : resolve()))),
  );
  await once(receiver, 'listening');
  const gitSha = 'a1'.repeat(20);
  Object.assign(env, {
    WGB_TELEMETRY_ENABLED: 'true',
    OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${receiver.address().port}`,
    OTEL_RESOURCE_ATTRIBUTES: 'host.name=PRIVATE_HOST,process.command=PRIVATE_COMMAND',
    GITHUB_ACTIONS: 'true',
    GITHUB_JOB: 'collect',
    GITHUB_SHA: gitSha,
    GITHUB_RUN_ID: '100021',
    GITHUB_RUN_ATTEMPT: '1',
  });
  const productionResource = {
    'service.name': 'raus-event-collector',
    'service.version': '1',
    'telemetry.policy.version': '2',
    'deployment.environment.name': 'production',
  };
  const attributes = (entries) =>
    Object.fromEntries(entries.map(({ key, value }) => [key, value.stringValue]));
  function readSignals(runId, attempt) {
    const traceLogResource = {
      ...productionResource,
      'vcs.ref.head.revision': gitSha,
      'cicd.pipeline.run.id': runId,
      'cicd.pipeline.run.attempt': attempt,
    };
    const entries = (name) => packets.flatMap((packet) => packet[name] ?? []);
    const spans = entries('resourceSpans');
    const logs = entries('resourceLogs');
    const metrics = entries('resourceMetrics');
    assert(spans.length && logs.length && metrics.length, 'all three signals must flush');
    for (const entry of [...spans, ...logs])
      assert.deepEqual(attributes(entry.resource.attributes), traceLogResource);
    for (const entry of metrics)
      assert.deepEqual(attributes(entry.resource.attributes), productionResource);
    assert.doesNotMatch(JSON.stringify(metrics), /vcs\.ref\.head\.revision|cicd\.pipeline\.run\./);
    return {
      spans: spans.flatMap((entry) => entry.scopeSpans.flatMap(({ spans }) => spans)),
      logs: logs.flatMap((entry) => entry.scopeLogs.flatMap(({ logRecords }) => logRecords)),
      metrics: metrics.flatMap((entry) => entry.scopeMetrics.flatMap(({ metrics }) => metrics)),
    };
  }
  outcome = 'both-drift';
  const approved = await dispatch('matching-aggregate', newHash);
  assert.deepEqual(approved.outputs, { publish: 'false' });
  assert(writes > originalWrites);
  const approvedMaster = JSON.parse(
    await readFile(join(approved.sandbox, 'collector-state', masterRel), 'utf8'),
  );
  assert.deepEqual(
    approvedMaster.sourceOccurrences
      .map((o) => [
        o.identity.sourceId,
        o.facts.availability,
        o.facts.lifecycle,
        o.facts.locationIds,
      ])
      .sort(),
    [
      [sourceA, 'unknown', 'unknown', []],
      [sourceB, 'sold_out', 'unknown', []],
    ],
  );
  const restored = join(root, 'restored');
  const budget = new TransferBudget(32 * 1024 ** 2);
  const latest = await readLatestObjects(store, { budget });
  await restoreObjectPaths({
    store,
    root: restored,
    latest,
    paths: [venueHealthPath],
    validateMaster,
    budget,
  });
  const health = JSON.parse(await readFile(join(restored, venueHealthPath), 'utf8'));
  assert.deepEqual(
    health.runs.map((run) => [run.runId, run.providers.map((p) => [p.providerId, p.recordCount])]),
    [
      [
        baseRun,
        [
          ['provider:badehaus', 17],
          [providerId, 20],
        ],
      ],
      [approvedMaster.runs.at(-1).runId, [['provider:cassiopeia', 2]]],
    ],
  );
  const approvedSignals = readSignals('100021', '1');
  const dispatchPayloads = JSON.stringify(packets);
  for (const input of Object.values(approved.inputs))
    assert(!dispatchPayloads.includes(input), 'dispatch input value was exported');
  assert.doesNotMatch(dispatchPayloads, /baseline_fingerprint|baseline_note/);
  const recordsGauge = approvedSignals.metrics.find(
    (m) => m.name === 'collector.provider.run.records',
  );
  assert.deepEqual(
    recordsGauge.gauge.dataPoints.map((p) => [attributes(p.attributes), p.asDouble]),
    [[{ 'collector.provider.id': providerId }, 2]],
  ); // Not the historical Badehaus record count of 17.
  const streak = approvedSignals.metrics.find(
    (m) => m.name === 'collector.provider.run.rejectionStreak',
  );
  assert.deepEqual(
    streak.gauge.dataPoints.map((p) => [attributes(p.attributes), p.asDouble]),
    [[{ 'collector.provider.id': providerId }, 0]],
  );
  const availability = approvedSignals.metrics.find(
    (m) => m.name === 'collector.provider.run.presence.availability',
  );
  assert.deepEqual(
    availability.gauge.dataPoints.map((p) => p.asDouble),
    [0.5],
  );
  const pointsFor = (signals, name) =>
    signals.metrics
      .filter((m) => m.name === `collector.provider.run.${name}`)
      .flatMap((m) => m.gauge.dataPoints.map((p) => [attributes(p.attributes), p.asDouble]));
  const providerPoint = (value) => [[{ 'collector.provider.id': providerId }, value]];
  assert.deepEqual(pointsFor(approvedSignals, 'droppedRows'), providerPoint(0));
  assert.deepEqual(pointsFor(approvedSignals, 'presenceDelta.availability'), providerPoint(-0.5));
  assert.deepEqual(pointsFor(approvedSignals, 'presenceDelta.lifecycle'), providerPoint(0));
  assert.deepEqual(pointsFor(approvedSignals, 'presenceDelta.doors'), []);
  assert.deepEqual(pointsFor(approvedSignals, 'presenceDelta.location'), []);
  assert(!approvedSignals.metrics.some((m) => m.name === 'collector.failureDossierWriteFailures'));
  assert(!approvedSignals.metrics.some((m) => m.name === 'collector.weekly.start'));

  packets.length = 0;
  outcome = 'non-drift';
  const sandbox = await mkdtemp(join(root, 'dossier-write-failure-'));
  Object.assign(env, {
    GITHUB_EVENT_NAME: 'schedule',
    GITHUB_RUN_ID: '100022',
    GITHUB_RUN_ATTEMPT: '2',
    RUNNER_TEMP: sandbox,
    GITHUB_OUTPUT: join(sandbox, 'output'),
    GITHUB_STEP_SUMMARY: join(sandbox, 'step-summary'),
  });
  await writeFile(join(sandbox, 'collection-dossiers'), 'PRIVATE_LOCAL_FILE');
  const approvedWrites = writes;
  await runCollection({ loadServices: () => services, createStore: () => store });
  assert.equal(await readFile(env.GITHUB_OUTPUT, 'utf8'), 'publish=false\n');
  assert(writes > approvedWrites, 'collection checkpoint survives dossier failure');
  assert.equal(stderr.mock.calls.at(-1).arguments[0], 'failure-dossier-write-failed');
  const scheduled = readSignals('100022', '2');
  const span = scheduled.spans.find((s) => s.name === 'collector.provider');
  const run = scheduled.spans.find((s) => s.name === 'collector.run');
  assert.equal(span.parentSpanId, run.spanId);
  assert.equal(span.traceId, run.traceId);
  assert.doesNotMatch(await readFile(env.GITHUB_STEP_SUMMARY, 'utf8'), new RegExp(run.traceId));
  const incident = JSON.parse(
    await readFile(join(sandbox, 'collection-incidents', 'summary.json'), 'utf8'),
  );
  assert.equal(incident.traceId, undefined);
  assert.equal(incident.providers[0].droppedRows[0].row, 9);
  assert.deepEqual(pointsFor(scheduled, 'droppedRows'), providerPoint(1));
  assert(!scheduled.metrics.some((m) => m.name.includes('.presenceDelta.')));
  assert.equal(attributes(span.attributes)['collector.provider.id'], providerId);
  assert.equal(attributes(span.attributes)['collector.adapter.version'], 'cassiopeia-html-v1');
  const failureCounter = scheduled.metrics.find(
    (m) => m.name === 'collector.failureDossierWriteFailures',
  );
  assert.deepEqual(
    failureCounter.sum.dataPoints.map((p) => [attributes(p.attributes), p.asDouble]),
    [
      [
        {
          'collector.stage': 'report',
          'collector.outcome': 'failed',
          'collector.error.code': 'storage',
        },
        1,
      ],
    ],
  );
  assert(
    scheduled.logs.some(
      (l) => attributes(l.attributes)['collector.failure.code'] === 'failure-dossier-write-failed',
    ),
  );
  assert.doesNotMatch(
    JSON.stringify(packets),
    /PRIVATE_|example\.invalid|studio performance|author\.email|commit\.message/,
  );

  // All providers fail or are blocked in these full-collection fixtures: start is not success.
  for (const [job, cron, attempt, marker] of [
    ['collect', '0 9 * * 3', '1', [1]],
    ['collect', '30 14-22/2 * * 3', '1', []],
    ['collect', '', '1', []],
    ['transient-retries', '0 9 * * 3', '1', []],
    ['collect', '0 9 * * 3', '2', []],
  ]) {
    packets.length = 0;
    const temp = await mkdtemp(join(root, 'weekly-start-'));
    Object.assign(env, {
      GITHUB_JOB: job,
      COLLECTION_SCHEDULE: cron,
      COLLECTION_VENUE: '',
      GITHUB_RUN_ATTEMPT: attempt,
      RUNNER_TEMP: temp,
      GITHUB_OUTPUT: join(temp, 'output'),
      GITHUB_STEP_SUMMARY: join(temp, 'step-summary'),
    });
    const before = writes;
    await assert.rejects(
      runCollection({ loadServices: () => services, createStore: () => store }),
      { message: 'publication-guard-failed' },
    );
    assert(writes > before, 'a rejected publication still preserves the checkpoint');
    const signals = readSignals('100022', attempt);
    const { metrics } = signals;
    assert.deepEqual(pointsFor(signals, 'droppedRows'), providerPoint(1)); // No synthetic zeros for other providers.
    const points = metrics
      .filter((m) => m.name === 'collector.weekly.start')
      .flatMap((m) => m.gauge.dataPoints);
    assert.deepEqual(
      points.map((p) => [attributes(p.attributes), p.asDouble]),
      marker.map((value) => [{}, value]),
      `${job} ${cron} attempt ${attempt}`,
    );
  }
});

test('full runs open one issue per condition, comment on repeats and close at affirmative clearance', async () => {
  const { reads, records, sync } = harness();
  const failure = {
    summary: null,
    collect: 'failure',
    deploy: 'skipped',
    publishedAt: '2026-11-27T11:59:59Z',
  };
  assert.deepEqual(await sync(failure), []);
  assert.deepEqual(
    records.map((i) => i.body.split('\n')[0]),
    [
      '<!-- collector-incident:run:run-failed -->',
      '<!-- collector-incident:run:published-data-stale -->',
    ],
  );
  assert.match(records[1].body, /Age: 120 hours/);
  for (let i = 0; i < 2; i++)
    assert.deepEqual(await sync({ ...failure, eventName: 'workflow_dispatch', runId: 102 }), []);
  assert.equal(records.length, 2);
  assert.deepEqual(
    records.map((i) => i.comments.length),
    [1, 1],
  );
  assert(records.every((i) => i.comments[0].body.includes('/actions/runs/102')));
  assert.deepEqual(
    await sync({
      runId: 103,
      summary: recovered,
      deploy: 'failure',
      publishedAt: '2026-11-27T12:00:00Z',
    }),
    [],
  );
  assert.deepEqual(
    records.map((i) => i.state),
    ['open', 'closed', 'open'],
  );
  assert.match(records[0].comments[1].body, /Failed job: `deploy-blob`/);
  const siteReads = reads.site;
  assert.deepEqual(
    await sync({
      runId: 104,
      summary: recovered,
      publish: 'true',
      publishedAt: failure.publishedAt,
    }),
    [],
  );
  assert.equal(reads.site, siteReads, 'a successful dispatch does not read the old homepage');
  assert.equal(records.length, 3);
  assert.equal(records[0].state, 'closed');
  assert.match(records[0].comments[2].body, /Collection and deployment dispatch both succeeded/);
  assert.deepEqual(await sync({ ...failure, runId: 105 }), []);
  assert.equal(
    records.filter((i) => i.state === 'open' && i.body.startsWith('<!-- collector-incident:run:'))
      .length,
    2,
  );
});

test('R2 publication guard failures have a distinct incident that clears only after a passing dispatch', async () => {
  const { records, sync } = harness();
  const guard = {
    collect: 'failure',
    deploy: 'skipped',
    failureCode: 'publication-guard-failed',
    summary: recovered,
  };
  const runIssues = () => records.filter((i) => i.body.startsWith('<!-- collector-incident:run:'));
  assert.deepEqual(await sync(guard), []);
  assert.deepEqual(
    runIssues().map((i) => i.title),
    ['Collector: publication-guard-failed'],
  );
  const [issue] = runIssues();
  assert.match(issue.body, /current publication was not changed/);
  assert.deepEqual(await sync({ ...guard, runId: 102 }), []);
  assert.equal(runIssues().length, 1);
  assert.deepEqual(await sync({ ...guard, runId: 103, collect: 'success', publish: 'false' }), []);
  assert.equal(issue.state, 'open');
  assert.deepEqual(
    await sync({ ...guard, runId: 104, collect: 'success', deploy: 'success', publish: 'true' }),
    [],
  );
  assert.equal(issue.state, 'closed');
  assert.match(issue.comments.at(-1).body, /publication passed and deployment was dispatched/);
});

test('a successful single-venue retry updates the Blob pointer with the guarded full master', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hosted-publication-retry-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-10-24T12:00:00Z') });
  t.mock.method(globalThis, 'fetch', () => assert.fail('offline fixture attempted real HTTP'));
  t.mock.method(console, 'log', () => {});
  const clock = () => new Date().toISOString();
  const copies = ['fixture-prior', 'fixture-retry', 'fixture-unattempted', 'comedy-cafe-berlin'];
  const fixtures = copies.map((name) =>
    JSON.parse(
      JSON.stringify(approvalFixture).replace(
        /((?:venue|provider):)fixture\b|((?:venue|location|source|observation):[a-z0-9-]+)/g,
        (_match, prefix, id) => (prefix ? `${prefix}${name}` : `${id}-${name}`),
      ),
    ),
  );
  const registry = { schemaVersion: 1 };
  for (const key of ['venues', 'locations', 'providers', 'sources'])
    registry[key] = fixtures.flatMap((fixture) => fixture.registry[key]);
  const adapters = Object.fromEntries(
    fixtures.map((fixture) => {
      const [definition] = fixture.registry.providers;
      return [
        definition.id,
        {
          definition,
          async collect({ runId, scope }) {
            const result = JSON.parse(
              JSON.stringify(fixture.results[0]).replaceAll(fixture.runId, runId),
            );
            Object.assign(result, {
              requestedScope: scope,
              startedAt: clock(),
              finishedAt: clock(),
            });
            const [source] = result.sources;
            Object.assign(source, {
              requestedScope: scope,
              startedAt: clock(),
              finishedAt: clock(),
            });
            source.partitions[0].scope = scope;
            return result;
          },
        },
      ];
    }),
  );
  const services = { registry, clock, adapters };
  const seedRoot = join(root, 'seed');
  await assert.rejects(
    collectionRequest({ COLLECTION_VENUE: 'venue:comedy-cafe-berlin' }, registry),
    {
      message: 'Unknown or disabled venue ID',
    },
  );
  const seed = await collect(
    { venueIds: ['venue:fixture-prior', 'venue:comedy-cafe-berlin'] },
    {
      ...services,
      paths: {
        masterPath: join(seedRoot, 'data/master.json'),
        reportDirectory: join(seedRoot, 'data/runs'),
        captureDirectory: join(seedRoot, 'captures'),
        ledgerDirectory: join(seedRoot, 'ledgers'),
      },
      allocateRunId: () => 'run:prior',
    },
  );
  assert.equal(seed.summary.accepted, 2);
  const objects = new Map();
  let revision = 0;
  const store = {
    get: (key) => objects.get(key) ?? null,
    put(key, bytes, etag) {
      assert.equal(objects.get(key)?.etag ?? null, etag);
      objects.set(key, { bytes: Buffer.from(bytes), etag: String(++revision) });
    },
    usedBytes: () => 0,
  };
  await saveObjectCheckpoint({
    store,
    root: seedRoot,
    base: null,
    bootstrap: true,
    sourceCommit: 'a'.repeat(40),
    now: clock(),
    budget: new TransferBudget(32 * 1024 ** 2),
    validateMaster: (bytes, opts) => validateMaster(bytes, { ...opts, registry }),
    compressManifest: true,
  });
  const snapshot = exportPublicSnapshot(seed.master, { now: clock() });
  assert.equal(snapshot.events.length, 2);
  const bytes = Buffer.from(JSON.stringify(snapshot));
  const provenanceBytes = Buffer.from(
    JSON.stringify({ sha256: sha256(bytes), eventCount: 2, notices: 0 }),
  );
  const initial = await publishSnapshot(store, null, bytes, provenanceBytes, {
    bytes,
    provenanceBytes,
  });

  t.mock.timers.tick(60_000);
  const retry = {
    mode: 'collect-and-publish',
    venue: 'venue:fixture-retry',
    transient_retry_for: 'provider:fixture-retry',
    defer_publication: 'false',
  };
  const eventPath = join(root, 'event.json');
  const outputPath = join(root, 'output');
  await writeFile(eventPath, JSON.stringify({ inputs: retry }));
  t.mock.property(process, 'env', {
    GITHUB_EVENT_NAME: 'workflow_dispatch',
    GITHUB_REF: 'refs/heads/main',
    GITHUB_ACTOR: bot.login,
    GITHUB_RUN_ATTEMPT: '1',
    GITHUB_EVENT_PATH: eventPath,
    RUNNER_TEMP: root,
    GITHUB_OUTPUT: outputPath,
    COLLECTION_MODE: retry.mode,
    COLLECTION_VENUE: retry.venue,
    COLLECTION_TRANSIENT_RETRY_FOR: retry.transient_retry_for,
  });
  await runCollection({ loadServices: () => services, createStore: () => store });
  assert.equal(await readFile(outputPath, 'utf8'), 'publish=true\n');
  const pointer = await readPublicationPointer(store);
  assert.equal(pointer.previous, initial);
  const published = (await readSnapshotPublication(store, pointer)).snapshot;
  assert.equal(published.generatedAt, clock());
  assert.equal(published.events.length, 2);
  assert(!JSON.stringify(published).includes('comedy-cafe-berlin'));
  assert.deepEqual(
    published.coverage.filter((p) => p.lastAcceptedAt).map((p) => p.providerId),
    ['provider:fixture-prior', 'provider:fixture-retry'],
  );

  t.mock.timers.tick(60_000);
  const fullRoot = await mkdtemp(join(root, 'full-'));
  Object.assign(process.env, {
    GITHUB_EVENT_NAME: 'schedule',
    RUNNER_TEMP: fullRoot,
    COLLECTION_VENUE: '',
    COLLECTION_TRANSIENT_RETRY_FOR: '',
  });
  await runCollection({ loadServices: () => services, createStore: () => store });
  const incident = JSON.parse(await readFile(join(fullRoot, 'collection-incidents/summary.json')));
  assert.deepEqual(
    incident.providers.map((p) => p.providerId),
    ['provider:fixture-prior', 'provider:fixture-retry', 'provider:fixture-unattempted'],
  );
  const summary = JSON.parse(await readFile(join(fullRoot, 'publication/summary.json')));
  assert.equal(summary.coverageTotal, 3);
  assert.match(summary.checkpoint.key, /\.json\.gz$/);
});

test('offline recovery previews only the target and never writes checkpoint or public objects', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'recovery-preview-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  t.mock.method(globalThis, 'fetch', () => assert.fail('offline fixture attempted HTTP'));
  t.mock.method(console, 'log', () => {});
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-10-24T12:00:00Z') });
  const clock = () => new Date().toISOString();
  const [target, other] = ['venue:fixture-a', 'venue:fixture-b'];
  const providerId = 'provider:fixture-a';
  const descriptions = new Map([
    [target, 'original target'],
    [other, 'original neighbor'],
  ]);
  const fixtures = ['a', 'b'].map((suffix) =>
    JSON.parse(
      JSON.stringify(approvalFixture).replace(
        /((?:venue|location|provider|source|observation):[a-z0-9-]+)/g,
        `$1-${suffix}`,
      ),
    ),
  );
  const registry = ProviderRegistrySchema.parse({
    schemaVersion: 1,
    ...Object.fromEntries(
      ['venues', 'locations', 'providers', 'sources'].map((key) => [
        key,
        fixtures.flatMap((item) => item.registry[key]),
      ]),
    ),
  });
  const services = {
    registry,
    clock,
    adapters: Object.fromEntries(
      fixtures.map((item) => {
        const [definition] = item.registry.providers;
        return [
          definition.id,
          {
            definition,
            async collect({ runId, scope }) {
              const result = JSON.parse(
                JSON.stringify(item.results[0]).replaceAll(item.runId, runId),
              );
              const [source] = result.sources;
              for (const row of [result, source])
                Object.assign(row, {
                  requestedScope: scope,
                  startedAt: clock(),
                  finishedAt: clock(),
                });
              source.partitions[0].scope = scope;
              source.observations[0].facts.description = descriptions.get(definition.venueId);
              return result;
            },
          },
        ];
      }),
    ),
  };
  const seedRoot = join(root, 'seed');
  const seed = await collect(
    {},
    {
      ...services,
      paths: {
        masterPath: join(seedRoot, 'data/master.json'),
        reportDirectory: join(seedRoot, 'data/runs'),
        ledgerDirectory: join(seedRoot, 'ledgers'),
        captureDirectory: join(seedRoot, 'captures'),
      },
    },
  );
  assert.equal(seed.summary.accepted, 2, JSON.stringify(seed.diagnostics));
  const objects = new Map();
  let revision = 0;
  const store = {
    get: (key) => objects.get(key) ?? null,
    put(key, bytes, etag) {
      assert.equal(objects.get(key)?.etag ?? null, etag);
      objects.set(key, { bytes: Buffer.from(bytes), etag: String(++revision) });
    },
    usedBytes: () => 0,
  };
  await saveObjectCheckpoint({
    store,
    root: seedRoot,
    base: null,
    bootstrap: true,
    sourceCommit: 'a'.repeat(40),
    now: clock(),
    budget: new TransferBudget(32 * 1024 ** 2),
    validateMaster: (bytes, opts) => validateMaster(bytes, { ...opts, registry }),
  });
  const previous = exportPublicSnapshot(seed.master, { now: clock() });
  assert.equal(previous.events.length, 2);
  const publishBase = async (snapshot) => {
    const bytes = Buffer.from(JSON.stringify(snapshot));
    const provenanceBytes = Buffer.from(
      JSON.stringify({
        sha256: sha256(bytes),
        eventCount: snapshot.events.length,
        notices: snapshot.notices.length,
      }),
    );
    return publishSnapshot(store, await readPublicationPointer(store), bytes, provenanceBytes, {
      bytes,
      provenanceBytes,
    });
  };
  const publicationKey = await publishBase(previous);
  await store.put(weeklyStatusKey, Buffer.from('{"schemaVersion":1,"runs":[]}'), null);
  const env = {};
  t.mock.property(process, 'env', env);
  const checkpointOnly = async (venue) => {
    t.mock.timers.tick(60_000);
    const temp = await mkdtemp(join(root, 'collect-'));
    const event = join(temp, 'event.json');
    await writeFile(event, JSON.stringify({ inputs: { mode: 'collect-and-publish', venue } }));
    Object.assign(env, {
      RUNNER_TEMP: temp,
      GITHUB_EVENT_NAME: 'workflow_dispatch',
      GITHUB_EVENT_PATH: event,
      GITHUB_OUTPUT: join(temp, 'output'),
      GITHUB_REF: 'refs/heads/main',
      COLLECTION_VENUE: venue,
    });
    await runCollection({ loadServices: () => services, createStore: () => store });
    assert.equal(await readFile(env.GITHUB_OUTPUT, 'utf8'), 'publish=false\n');
    const { runId } = JSON.parse(await readFile(join(temp, 'publication/summary.json')));
    const { pointer, manifest } = await readLatestObjects(store, {
      budget: new TransferBudget(32 * 1024 ** 2),
    });
    return {
      publicationKey,
      checkpointSha256: pointer.manifest.sha256,
      sourceCommit: manifest.sourceCommit,
      runId,
      providerId,
    };
  };
  const scratch = join(root, 'scratch');
  await mkdir(scratch);
  const inventory = () => [...objects].map(([key, { etag, bytes }]) => [key, etag, sha256(bytes)]);
  const preview = async (pins, get = store.get) => {
    const before = inventory();
    const beforeRevision = revision;
    try {
      return await previewScopedRecovery({ store: { get }, pins, scratch });
    } finally {
      assert.deepEqual(inventory(), before);
      assert.equal(revision, beforeRevision);
      assert.deepEqual(await readdir(scratch), []);
    }
  };

  descriptions.set(target, 'repaired target');
  const clean = await checkpointOnly(target);
  const { snapshot: candidate, kind, reportSha256 } = await preview(clean);
  assert.equal(kind, 'offline-preview');
  assert.match(reportSha256, /^[a-f0-9]{64}$/);
  const b = previous.events.find((e) => e.description === 'original neighbor');
  const a = previous.events.find((e) => e.description === 'original target');
  assert.equal(candidate.events.length, 2);
  assert.deepEqual(
    candidate.events.find((e) => e.id === b.id),
    b,
  );
  const repaired = candidate.events.find((e) => e.id === a.id);
  assert.deepEqual(repaired.aliases, a.aliases);
  assert.equal(repaired.description, 'repaired target');
  assert.deepEqual(
    candidate.coverage.find((p) => p.venueId === other),
    previous.coverage.find((p) => p.venueId === other),
  );
  assert.deepEqual(candidate.venues, previous.venues);
  assert.deepEqual(candidate.locations, previous.locations);
  assert.deepEqual(candidate.notices, previous.notices);
  assert.equal(candidate.generatedAt, clock());
  const collectedAt = Date.now();
  t.mock.timers.setTime(Date.parse('2026-10-28T12:00:00Z'));
  assert.deepEqual((await preview(clean)).snapshot, candidate, 'preview uses the pinned run time');
  t.mock.timers.setTime(collectedAt);

  await assert.rejects(preview(undefined), /missing or invalid pins/);
  await assert.rejects(preview({ ...clean, publicationKey: '0'.repeat(64) }), /stale public base/);
  await assert.rejects(preview({ ...clean, checkpointSha256: '0'.repeat(64) }), /stale checkpoint/);
  await assert.rejects(preview({ ...clean, sourceCommit: '0'.repeat(40) }), /stale checkpoint/);
  await assert.rejects(
    preview({ ...clean, providerId: 'provider:fixture-b' }),
    /not an accepted target-only repair/,
  );
  let reads = 0;
  await assert.rejects(
    preview(clean, (key) => {
      const object = store.get(key);
      return key === objectLatestKey && ++reads === 2 ? { ...object, etag: 'changed' } : object;
    }),
    /base changed during preview/,
  );

  // The new row can be target-only while its previous version was shared.
  const shared = structuredClone(previous);
  shared.events.find((e) => e.id === a.id).locationIds.push(b.locationIds[0]);
  await assert.rejects(
    preview({ ...clean, publicationKey: await publishBase(shared) }),
    /non-target or shared/,
  );
  const sharedCoverage = structuredClone(previous);
  sharedCoverage.coverage
    .find((p) => p.providerId === providerId)
    .sources[0].partitions[0].locationIds.push(b.locationIds[0]);
  await assert.rejects(
    preview({ ...clean, publicationKey: await publishBase(sharedCoverage) }),
    /target coverage is shared/,
  );
  const aliased = structuredClone(previous);
  aliased.events.find((e) => e.id === a.id).aliases.push('event:unreviewed-alias');
  await assert.rejects(
    preview({ ...clean, publicationKey: await publishBase(aliased) }),
    /public identity changed/,
  );
  const withExpired = structuredClone(previous);
  withExpired.events.push({
    ...structuredClone(a),
    id: 'event:matinee',
    aliases: [],
    schedule: {
      ...a.schedule,
      show: {
        ...a.schedule.show,
        localDate: '2026-10-24',
        localTime: '10:00',
        resolution: 'resolved',
        instant: '2026-10-24T08:00:00Z',
        offset: '+02:00',
      },
    },
  });
  withExpired.generatedAt = '2026-10-24T07:59:59Z';
  await assert.rejects(
    preview({ ...clean, publicationKey: await publishBase(withExpired) }),
    /public record removed or expired/,
  );

  await publishBase(previous);
  descriptions.set(other, 'pending neighbor');
  await checkpointOnly(other);
  descriptions.set(target, 'second target correction');
  const mixed = await checkpointOnly(target);
  await assert.rejects(preview(mixed), /non-target coverage changed/);

  // Even if coverage was already public, a pending field change alone must still hold.
  const currentSummary = await readLatestObjects(store, {
    budget: new TransferBudget(32 * 1024 ** 2),
  });
  const state = join(root, 'mixed-master');
  await restoreObjectPaths({
    store,
    root: state,
    latest: currentSummary,
    paths: ['data/master.json'],
    validateMaster: (bytes) => validateMaster(bytes, { registry }),
    budget: new TransferBudget(32 * 1024 ** 2),
  });
  const mixedMaster = JSON.parse(await readFile(join(state, 'data/master.json')));
  const coverageOnly = {
    ...previous,
    coverage: exportPublicSnapshot(mixedMaster, { now: clock() }).coverage,
  };
  await assert.rejects(
    preview({ ...mixed, publicationKey: await publishBase(coverageOnly) }),
    /non-target or shared/,
  );
});

for (const changed of [false, true]) {
  test(
    changed
      ? 'a recollect with changed ticket facts writes a checkpoint'
      : 'a proven repeat recollect writes no checkpoint bytes',
    async (t) => {
      const root = await mkdtemp(join(tmpdir(), 'hosted-recollect-checkpoint-'));
      t.after(() => rm(root, { recursive: true, force: true }));
      t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-10-24T12:00:00Z') });
      t.mock.method(console, 'log', () => {});
      const clock = () => new Date().toISOString();
      const registry = ProviderRegistrySchema.parse(approvalFixture.registry);
      const [definition] = registry.providers;
      const [provider] = approvalFixture.results;
      const url = provider.sources[0].scopeEvidence[0].url;
      t.mock.method(globalThis, 'fetch', (requested) => {
        assert.equal(requested, url);
        return new Response('synthetic programme');
      });
      const oldTicket = 'https://example.invalid/tickets/original';
      const newTicket = 'https://example.invalid/tickets/new-destination';
      let ticket = oldTicket;
      let attempts = 0;
      const services = {
        clock,
        registry,
        adapters: {
          [definition.id]: {
            definition,
            async collect({ runId, scope }, { transport }) {
              attempts++;
              const { capture } = await transport.get(url);
              const result = JSON.parse(
                JSON.stringify(provider)
                  .replaceAll(approvalFixture.runId, runId)
                  .replaceAll(provider.sources[0].scopeEvidence[0].captureHash, capture.sha256),
              );
              const [source] = result.sources;
              for (const row of [result, source])
                Object.assign(row, {
                  requestedScope: scope,
                  startedAt: clock(),
                  finishedAt: clock(),
                });
              source.partitions[0].scope = scope;
              source.observations[0].ticketUrls = [ticket];
              return result;
            },
          },
        },
      };
      const seed = join(root, 'seed');
      const seeded = await collect(
        { from: '2026-10-24', sourceMaxRequests: 12000, sourceRunTimeoutMs: 900000 },
        {
          ...services,
          paths: {
            masterPath: join(seed, 'data/master.json'),
            reportDirectory: join(seed, 'data/runs'),
            captureDirectory: join(seed, '.local/event-collector/captures'),
            ledgerDirectory: join(seed, 'ledgers'),
          },
        },
      );
      assert.equal(seeded.summary.accepted, 1);
      const blobs = new Map(),
        writes = [];
      const store = {
        get: (key) => blobs.get(key) ?? null,
        put(key, bytes, etag) {
          assert.equal(etag, blobs.get(key)?.etag ?? null);
          writes.push(bytes.length);
          blobs.set(key, { bytes: Buffer.from(bytes), etag: String(writes.length) });
        },
        usedBytes: () => 0,
      };
      const validate = (bytes, opts) => validateMaster(bytes, { ...opts, registry });
      const budget = () => new TransferBudget(32 * 1024 ** 2);
      const base = await saveObjectCheckpoint({
        store,
        root: seed,
        bootstrap: true,
        sourceCommit: 'a'.repeat(40),
        now: clock(),
        validateMaster: validate,
        budget: budget(),
      });
      const pointer = blobs.get(objectLatestKey);
      const start = writes.length;

      t.mock.timers.tick(60_000);
      if (changed) ticket = newTicket;
      t.mock.property(process, 'env', { RUNNER_TEMP: root, COLLECTION_VENUE: definition.venueId });
      await runCollection({ loadServices: () => services, createStore: () => store });
      const summary = JSON.parse(await readFile(join(root, 'publication/summary.json')));
      assert.equal(
        attempts,
        2,
        'the collector accepted a fresh attempt rather than skipping source I/O',
      );
      assert.equal(summary.collection.accepted, 1);
      assert.equal(summary.status, 'publication-not-required');
      if (changed) {
        assert.equal(summary.checkpointSequence, base.manifest.sequence + 1);
        assert.equal(summary.checkpointSkippedBytes, 0);
        assert.equal(
          summary.checkpointWrittenBytes,
          writes.slice(start).reduce((sum, n) => sum + n, 0),
        );
        assert.ok(summary.checkpointWrittenBytes > 0);
        await restoreObjectPaths({
          store,
          root: join(root, 'restored'),
          latest: await readLatestObjects(store, { budget: budget() }),
          paths: ['data/master.json'],
          validateMaster: validate,
          budget: budget(),
        });
        const saved = JSON.parse(await readFile(join(root, 'restored/data/master.json')));
        assert.deepEqual(saved.sourceOccurrences[0].currentTicketUrls, [newTicket]);
      } else {
        assert.equal(writes.length, start);
        assert.equal(blobs.get(objectLatestKey), pointer);
        assert.equal(summary.checkpointId, base.manifest.checkpointId);
        assert.equal(summary.runId, seeded.runId);
        assert.notEqual(summary.attemptedRunId, seeded.runId);
        assert.equal(summary.checkpointWrittenBytes, 0);
        assert.ok(summary.checkpointSkippedBytes > base.pointer.manifest.size);
      }
    },
  );
}

async function registryAdoptionFixture(t, names, { legacy = false } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'hosted-registry-adoption-'));
  const clock = () => new Date().toISOString();
  t.after(() => rm(root, { recursive: true, force: true }));
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-10-24T12:00:00Z') });
  const fetch = t.mock.method(globalThis, 'fetch', () =>
    assert.fail('offline fixture attempted HTTP'),
  );
  const log = t.mock.method(console, 'log', () => {});
  const copies = ['prior-a', 'prior-b', ...names].map((name) =>
    JSON.parse(
      JSON.stringify(approvalFixture).replace(
        /((?:venue|location|provider|source|observation):[a-z0-9-]+)/g,
        `$1-${name}`,
      ),
    ),
  );
  const registry = (fixtures) => ({
    schemaVersion: 1,
    ...Object.fromEntries(
      ['venues', 'locations', 'sources', 'providers'].map((key) => [
        key,
        fixtures.flatMap((fixture) => fixture.registry[key]),
      ]),
    ),
  });
  const before = registry(copies.slice(0, 2));
  const target = registry(copies);
  const spareVenue = { ...before.venues[0], id: 'venue:unserved', aliases: [], locationIds: [] };
  before.venues.push(spareVenue);
  target.venues.splice(2, 0, spareVenue);
  const added = copies.slice(2).map((f) => f.registry.providers[0].id);
  const active = added.map((providerId) => ({ providerId, active: true }));
  const registryRoot = pathToFileURL(root + '/');
  let predecessorPath, predecessor;
  if (legacy) {
    predecessor = before.providers[0];
    const slug = 'fixture-prior-a';
    const version = 'generated-v1';
    const promotionHash = 'a'.repeat(64);
    const helperClosureHash = 'b'.repeat(64);
    const bundle = { providerId: predecessor.id, slug, version, registry: copies[0].registry };
    target.providers[0] = { ...predecessor, coverageContractVersion: version };
    bundle.registry = { ...bundle.registry, providers: [target.providers[0]] };
    target.sources[0] = {
      ...target.sources[0],
      adapterVersion: sha256(JSON.stringify([predecessor.id, version, helperClosureHash])),
    };
    const bundleHash = sha256(JSON.stringify(JSON.parse(stableJson(bundle))));
    const paths = [
      [
        `scripts/checkpoints/legacy-predecessors/${slug}.json`,
        { promotionHash, registry: copies[0].registry },
      ],
      [
        `scripts/model-policy/venues/${slug}.json`,
        {
          schemaVersion: 2,
          transitions: [
            { origin: 'agent', packages: [{ slug, version, promotionHash, bundleHash }] },
          ],
        },
      ],
      [`apps/event-collector/dist/generated-venues/${slug}/${version}/bundle.json`, bundle],
      [
        `apps/event-collector/dist/generated-venues/${slug}/${version}/installation.json`,
        { promotionHash, bundleHash, helperClosureHash },
      ],
    ];
    for (const [path, value] of paths) {
      await mkdir(join(root, path, '..'), { recursive: true });
      await writeFile(join(root, path), JSON.stringify(value));
    }
    predecessorPath = join(root, paths[0][0]);
    active.push({ providerId: predecessor.id, slug, version, promotionHash, active: true });
  }
  catalog.push(...active);
  t.after(() => catalog.splice(-active.length, active.length));
  const calls = [];
  let atSource;
  let runRegistry = before;
  const adapters = Object.fromEntries(
    copies.map((fixture) => {
      const [definition] = fixture.registry.providers;
      return [
        definition.id,
        {
          get definition() {
            return runRegistry.providers.find((row) => row.id === definition.id);
          },
          async collect({ runId, scope }) {
            calls.push(definition.id);
            await atSource?.();
            const result = JSON.parse(
              JSON.stringify(fixture.results[0]).replaceAll(fixture.runId, runId),
            );
            for (const row of [result, ...result.sources])
              Object.assign(row, {
                requestedScope: scope,
                startedAt: clock(),
                finishedAt: clock(),
              });
            result.sources[0].partitions[0].scope = scope;
            if (legacy && definition.id === predecessor.id)
              result.sources[0].adapterVersion = runRegistry.sources[0].adapterVersion;
            return result;
          },
        },
      ];
    }),
  );
  const seedRoot = join(root, 'seed');
  const seed = await collect(
    {},
    {
      registry: ProviderRegistrySchema.parse(before),
      clock,
      adapters,
      paths: {
        masterPath: join(seedRoot, 'data/master.json'),
        reportDirectory: join(seedRoot, 'data/runs'),
        captureDirectory: join(seedRoot, 'captures'),
        ledgerDirectory: join(seedRoot, 'ledgers'),
      },
    },
  );
  assert.equal(seed.summary.accepted, 2, JSON.stringify(seed.diagnostics));
  calls.length = 0;
  const blobs = new Map(),
    writes = [];
  let interrupt = false;
  const store = {
    get: (key) => blobs.get(key) ?? null,
    put(key, bytes, etag) {
      assert.equal(blobs.get(key)?.etag ?? null, etag);
      if (interrupt && key === objectLatestKey) throw Error('interrupted checkpoint pointer write');
      writes.push(key);
      blobs.set(key, { bytes: Buffer.from(bytes), etag: String(writes.length) });
    },
    usedBytes: () => 0,
  };
  const validate = (registry) => (bytes, opts) => validateMaster(bytes, { ...opts, registry });
  const budget = () => new TransferBudget(32 * 1024 ** 2);
  await saveObjectCheckpoint({
    store,
    root: seedRoot,
    base: null,
    bootstrap: true,
    sourceCommit: 'a'.repeat(40),
    now: clock(),
    budget: budget(),
    validateMaster: validate(before),
  });
  const latest = () => readLatestObjects(store, { budget: budget() });
  const base = await latest();
  let attempt = 0;
  const env = { COLLECTION_DEFER_PUBLICATION: 'true' };
  t.mock.property(process, 'env', env);
  async function run(registry = target, mode = 'collect-and-publish') {
    runRegistry = registry;
    env.RUNNER_TEMP = join(root, `attempt-${++attempt}`);
    env.COLLECTION_MODE = mode;
    await mkdir(env.RUNNER_TEMP);
    await runCollection({
      loadServices: () => ({ registry: ProviderRegistrySchema.parse(registry), clock, adapters }),
      createStore: () => store,
      registryRoot,
    });
    return JSON.parse(await readFile(join(env.RUNNER_TEMP, 'publication/summary.json')));
  }
  let restore = 0;
  async function coldRead(checkpoint, registry) {
    const dest = join(root, `restore-${++restore}`);
    await restoreObjectPaths({
      store,
      root: dest,
      latest: checkpoint,
      paths: ['data/master.json'],
      validateMaster: validate(registry),
      budget: budget(),
    });
    return JSON.parse(await readFile(join(dest, 'data/master.json')));
  }
  return {
    run,
    target,
    before,
    seed: seed.master,
    active,
    calls,
    fetch,
    log,
    writes,
    base,
    latest,
    coldRead,
    predecessorPath,
    beforeSource: (callback) => {
      atSource = callback;
    },
    interrupt: () => {
      interrupt = true;
    },
  };
}

test('hosted registry adopts only an exact legacy predecessor with version-only drift', async (t) => {
  const f = await registryAdoptionFixture(t, [], { legacy: true });
  const mismatch = /Checkpoint registry requires a reviewed migration before collection/;
  const unchanged = f.writes.length;
  await assert.rejects(f.run(f.target, 'verify-state'), mismatch, 'read-only verification');
  for (const [label, mutate] of [
    ['location changed', (r) => (r.locations[0].address += ' changed')],
    ['source changed', (r) => r.sources[0].maxRequests++],
    ['unadmitted adapter version', (r) => (r.sources[0].adapterVersion = 'different-version')],
    ['another provider changed', (r) => (r.providers[1].coverageContractVersion = 'other')],
    ['provider rows reordered', (r) => r.providers.reverse()],
  ]) {
    const target = structuredClone(f.target);
    mutate(target);
    await assert.rejects(f.run(target), mismatch, label);
  }
  const predecessor = await readFile(f.predecessorPath);
  const wrongPredecessor = JSON.parse(predecessor);
  wrongPredecessor.registry.sources[0].adapterVersion = 'not-the-stored-version';
  await writeFile(f.predecessorPath, JSON.stringify(wrongPredecessor));
  await assert.rejects(f.run(), mismatch, 'retired definition does not match stored graph');
  await writeFile(f.predecessorPath, predecessor);
  assert.deepEqual(f.calls, []);
  assert.equal(f.writes.length, unchanged);

  f.beforeSource(async () => {
    const checkpoint = await f.latest();
    assert.equal(checkpoint.manifest.sequence, 2);
    assert.deepEqual(checkpoint.manifest.retained[0].manifest, f.base.pointer.manifest);
    assert.deepEqual(await f.coldRead(checkpoint, f.target), {
      ...f.seed,
      revision: f.seed.revision + 1,
      registry: f.target,
    });
  });
  const summary = await f.run();
  assert.equal(summary.collection.accepted, 2);
  assert.deepEqual(summary.registryAdoption, {
    providerIds: ['provider:fixture-prior-a'],
    rowCounts: { venues: 0, locations: 0, sources: 0, providers: 0 },
    oldRegistrySha256: sha256(stableJson(f.before)),
    newRegistrySha256: sha256(stableJson(f.target)),
    successors: [],
  });
  assert.equal(f.fetch.mock.callCount(), 0);
});

for (const names of [['new-a'], ['new-a', 'new-b']]) {
  test(`hosted collection adopts ${names.length} new generated provider(s) before source I/O, once`, async (t) => {
    const f = await registryAdoptionFixture(t, names);
    f.beforeSource(async () => {
      const checkpoint = await f.latest();
      assert.equal(checkpoint.manifest.sequence, 2);
      assert.deepEqual(checkpoint.manifest.retained[0].manifest, f.base.pointer.manifest);
      assert.deepEqual(await f.coldRead(checkpoint, f.target), {
        ...f.seed,
        revision: f.seed.revision + 1,
        registry: f.target,
        venues: f.target.venues,
        locations: f.target.locations,
      });
    });
    const first = await f.run();
    assert.equal(first.checkpointSequence, 3);
    assert.equal(first.collection.accepted, 2 + names.length);
    assert.deepEqual(first.registryAdoption, {
      providerIds: names.map((name) => `provider:fixture-${name}`),
      rowCounts: {
        venues: names.length,
        locations: 2 * names.length,
        sources: names.length,
        providers: names.length,
      },
      oldRegistrySha256: sha256(stableJson(f.before)),
      newRegistrySha256: sha256(stableJson(f.target)),
    });
    const checkpoint = await f.latest();
    const coldMaster = await f.coldRead(checkpoint, f.target);
    assert.deepEqual(coldMaster.registry, f.target);
    assert.equal(
      checkpoint.manifest.files.find((file) => file.path === 'data/master.json').size,
      Buffer.byteLength(JSON.stringify(coldMaster) + '\n'),
    );
    f.beforeSource(null);
    const second = await f.run();
    assert.equal(second.checkpointSequence, 4);
    assert.equal(second.collection.accepted, first.collection.accepted);
    assert.equal(second.registryAdoption, undefined);
    assert.equal(f.fetch.mock.callCount(), 0);
  });
}

test('hosted registry mismatch refuses unsafe graphs and read-only verification before source I/O', async (t) => {
  const f = await registryAdoptionFixture(t, ['new-a', 'new-b']);
  const unchanged = f.writes.length;
  const mismatch = /Checkpoint registry requires a reviewed migration before collection/;
  for (const [label, mutate] of [
    [
      'existing name changed',
      (r) => {
        r.venues[0].name += ' changed';
      },
    ],
    [
      'existing provider removed',
      (r) => {
        r.providers.shift();
      },
    ],
    [
      'existing rows reordered',
      (r) => {
        [r.venues[0], r.venues[1]] = [r.venues[1], r.venues[0]];
      },
    ],
    [
      'extra location on existing venue',
      (r) => {
        r.locations.push({ ...r.locations[0], id: 'location:extra', parentLocationId: null });
      },
    ],
    [
      'new provider reuses existing venue',
      (r) => {
        const provider = r.providers.at(-1);
        r.venues.pop();
        r.locations = r.locations.filter((l) => l.venueId !== provider.venueId);
        provider.venueId = 'venue:unserved';
        provider.locationIds = [];
        r.sources.at(-1).servedVenueIds = [provider.venueId];
        r.sources.at(-1).servedLocationIds = [];
      },
    ],
    [
      'disabled provider',
      (r) => {
        r.providers.at(-1).state = 'disabled';
      },
    ],
    [
      'shared source',
      (r) => {
        r.sources.pop();
        r.sources.at(-1).servedVenueIds.push(r.providers.at(-1).venueId);
        r.providers.at(-1).sourceIds = [r.sources.at(-1).id];
      },
    ],
  ]) {
    const target = structuredClone(f.target);
    mutate(target);
    await assert.rejects(f.run(target), mismatch, label);
  }
  await assert.rejects(f.run(f.target, 'verify-state'), mismatch);
  f.active.at(-1).active = false;
  await assert.rejects(f.run(), mismatch, 'inactive catalog entry');
  assert.deepEqual(f.calls, []);
  assert.equal(f.fetch.mock.callCount(), 0);
  assert.equal(f.writes.length, unchanged);
});

test('interruption before adoption pointer CAS preserves the prior recoverable checkpoint', async (t) => {
  const f = await registryAdoptionFixture(t, ['new-a']);
  f.interrupt();
  await assert.rejects(f.run(), /interrupted checkpoint pointer write/);
  const latest = await f.latest();
  assert.deepEqual(latest, f.base);
  assert.deepEqual(await f.coldRead(latest, f.before), f.seed);
  assert.deepEqual(f.calls, []);
  assert.equal(f.fetch.mock.callCount(), 0);
  assert.equal(f.log.mock.callCount(), 0);
});

const failureFor = (fields, index = 0) => ({ ...JSON.parse(rejected).providers[index], ...fields });
const summaryOf = (...providers) => JSON.stringify({ schemaVersion: 1, providers });

test('a missing slot is reported once on the owned run-failed incident and only a positive weekly outcome can close it', async () => {
  for (const existing of [false, true]) {
    const h = harness();
    const human = h.seed('run:run-failed', { user: { login: 'maintainer' } });
    const legacy = existing
      ? h.seed('run:22:run-failed', { labels: ['incident', 'storage-or-publication'] })
      : null;
    h.actions.listWorkflowRuns = () => actionResult('workflow_runs', []);
    for (const runId of [800, 800, 801]) assert.deepEqual((await h.check({ runId })).failures, []);
    const issue = h.records[1];
    assert.equal(h.records.length, 2);
    if (existing) assert.equal(issue, legacy);
    assert.deepEqual(issue.labels, ['incident', existing ? 'storage-or-publication' : 'unknown']);
    assert.equal(issue.comments.length, existing ? 1 : 0);
    assert.match(
      existing ? issue.comments[0].body : issue.body,
      /Code: `scheduled-collection-missing`.*2026-12-02[\s\S]*\/runs\/800$/,
    );
    assert.deepEqual(human.comments, []);

    // One late start suppresses new missing notices, but isn't recovery of a
    // failed collect/deployment dispatch. A scoped or manual run cannot erase the miss.
    h.actions.listWorkflowRuns = () =>
      actionResult('workflow_runs', [
        {
          id: 802,
          event: 'schedule',
          head_branch: 'main',
          status: 'completed',
          created_at: '2026-12-03T07:12:00Z',
        },
      ]);
    h.actions.listJobsForWorkflowRunAttempt = () =>
      actionResult('jobs', [
        {
          run_id: 802,
          name: 'collect',
          status: 'completed',
          conclusion: 'success',
          started_at: '2026-12-03T07:32:00Z',
        },
      ]);
    const full = { summary: summaryOf() };
    await h.sync({ ...full, runId: 802, deploy: 'failure' });
    assert.match(issue.comments.at(-1).body, /Failed job: `deploy-blob`/);
    assert.deepEqual(await h.check({ at: '2026-12-03T09:00:00Z', runId: 803 }), {
      failures: [],
      infos: [],
    });
    for (const control of [
      { eventName: 'workflow_dispatch' },
      { attempt: 2 },
      { schedule: '30 14-22/2 * * 3' },
      { deploy: 'cancelled' },
      { deploy: 'skipped', publish: '' },
    ])
      assert.deepEqual(await h.sync({ ...full, ...control, runId: 804 }), []);
    assert.equal(issue.state, 'open');
    assert.equal(issue.comments.length, existing ? 3 : 2);
    assert.match(
      issue.comments.at(-1).body,
      /Full collection succeeded|Collection and deployment dispatch both succeeded/,
    );
    assert.deepEqual(
      await h.sync({ ...full, runId: 805, deploy: 'skipped', publish: 'false' }),
      [],
    );
    assert.equal(issue.state, 'closed');
    assert.match(issue.comments.at(-1).body, /Collection succeeded; no publication was required/);
    assert.equal(human.state, 'open');
    assert.deepEqual(h.dispatches, []);
    h.actions.listWorkflowRuns = () => actionResult('workflow_runs', []);
    assert.deepEqual((await h.check({ at: '2026-12-03T11:00:00Z', runId: 806 })).failures, []);
    assert.equal(h.records.length, 2, 'same slot is not reported again after closure');
    assert.deepEqual((await h.check({ at: '2026-12-10T07:00:00Z', runId: 807 })).failures, []);
    assert.equal(h.records.length, 3);
    assert.match(h.records[2].body, /scheduled-collection-missing.*2026-12-09/);
  }
});

test('only a successful full run with an affirmative publication skip closes run-failed', async () => {
  const { seed, sync } = harness();
  const issue = seed('run:run-failed');
  const full = { summary: summaryOf(), collect: 'success', deploy: 'skipped' };
  for (const control of [
    { publish: '' },
    { publish: 'true' },
    { publish: 'False' },
    { publish: 'false', collect: 'cancelled' },
    { publish: 'false', collect: 'unknown' },
    { publish: 'false', deploy: 'cancelled' },
    { publish: 'false', deploy: 'unknown' },
    {
      publish: 'false',
      eventName: 'workflow_dispatch',
      venue: 'venue:example-hall',
      summary: summaryOf(failureFor({ accepted: true, codes: [] })),
    },
  ]) {
    assert.deepEqual(await sync({ ...full, ...control }), []);
    assert.deepEqual([issue.state, issue.comments.length], ['open', 0]);
  }
  assert.deepEqual(await sync({ ...full, publish: 'false', runId: 102 }), []);
  assert.equal(issue.state, 'closed');
  assert.match(
    issue.comments[0].body,
    /Collection succeeded; no publication was required.*[\s\S]*\/runs\/102/,
  );
});

test('an accepted automatic retry can independently close its provider and open or update run-failed', async () => {
  const accepted = failureFor({ accepted: true, codes: [] }, 2);
  const scope = {
    eventName: 'workflow_dispatch',
    actor: bot.login,
    venue: accepted.venueId,
    deploy: 'failure',
    publish: 'true',
    summary: summaryOf(accepted),
    inputs: {
      mode: 'collect-and-publish',
      venue: accepted.venueId,
      transient_retry_for: accepted.providerId,
      defer_publication: 'false',
    },
  };
  const { records, seed, sync, reads } = harness();
  const provider = seed(accepted.providerId);
  for (const control of [
    { inputs: undefined },
    { actor: 'maintainer' },
    { attempt: 2 },
    { publish: '' },
    { collect: 'failure' },
    { deploy: 'skipped' },
    { deploy: 'cancelled' },
    { deploy: 'success' },
    { inputs: { ...scope.inputs, transient_retry_for: 'provider:someone-else' } },
    { summary: summaryOf(accepted, failureFor({})) },
    { summary: summaryOf(failureFor({}, 2)) },
  ]) {
    const h = harness();
    assert.deepEqual(await h.sync({ ...scope, ...control }), []);
    assert(!h.records.some((i) => i.body.startsWith('<!-- collector-incident:run:run-failed -->')));
  }
  for (const runId of [103, 103, 104, 104]) assert.deepEqual(await sync({ ...scope, runId }), []);
  assert.deepEqual([provider.state, provider.comments.length], ['closed', 1]);
  const incident = records.find((i) =>
    i.body.startsWith('<!-- collector-incident:run:run-failed -->'),
  );
  assert.equal(records.length, 2);
  assert.deepEqual(incident.labels, ['incident', 'storage-or-publication']);
  assert.match(incident.body, /Failed job: `deploy-blob`\.[\s\S]*\/runs\/103/);
  assert.equal(incident.comments.length, 1);
  await sync({ ...scope, runId: 105, deploy: 'success' });
  assert.equal(incident.state, 'open');
  assert.equal(reads.site, 0);
  await sync({ runId: 106, summary: summaryOf() });
  assert.equal(incident.state, 'closed');
});

test('the production watch deduplicates a stale → unknown → confirmed lifecycle without touching other issues', async () => {
  const { watch, records, seed, reads } = harness();
  const human = seed('production-release', { user: { login: 'maintainer' } });
  const pull = seed('production-release', { pull_request: {} });
  const other = seed('run:run-failed');
  for (const input of [
    { eventName: 'push' },
    { eventName: 'workflow_dispatch' },
    { ref: 'refs/heads/topic' },
    { schedule: '0 9 * * 3' },
    { status: '' },
    { status: 'stale\nPRIVATE' },
    { sha: 'PRIVATE' },
    { outcome: 'failure' },
    { outcome: 'skipped' },
  ])
    await watch(input);
  assert.equal(reads.issues, 0);
  for (let repeat = 0; repeat < 2; repeat++) await watch();
  assert.equal(records.length, 4);
  const issue = records[3];
  assert.deepEqual(issue.labels, ['incident']);
  assert.match(
    issue.body,
    /^<!-- collector-incident:production-release -->\nProduction release: STALE\./,
  );
  assert.match(issue.body, /\/runs\/101$/);
  for (let repeat = 0; repeat < 2; repeat++)
    await watch({ runId: 102, status: 'age-unknown', sha: '' });
  assert.equal(issue.comments.length, 1);
  assert.match(issue.comments[0].body, /AGE UNKNOWN\.[\s\S]*\/runs\/102$/);
  for (const control of [
    { status: 'not-stale' },
    { status: 'indeterminate', sha: '' },
    { status: 'current', sha: '' },
    { status: 'current', outcome: 'failure' },
    { status: 'current', eventName: 'push' },
    { status: 'newer', eventName: 'workflow_dispatch' },
  ])
    await watch({ runId: 103, ...control });
  assert.deepEqual([issue.state, issue.comments.length], ['open', 1]);
  await watch({ runId: 104, status: 'current' });
  await watch({ runId: 104, status: 'current' });
  await watch(); // Delayed duplicate of the first stale observation.
  assert.equal(records.length, 4);
  assert.deepEqual([issue.state, issue.comments.length], ['closed', 2]);
  await watch({ runId: 105 });
  await watch({ runId: 104, status: 'current' }); // Cannot close a later regression.
  assert.equal(records[4].state, 'open');
  await watch({ runId: 106, status: 'newer', sha: 'b'.repeat(40) });
  assert.equal(records[4].state, 'closed');
  assert.match(records[4].comments[0].body, /NEWER\.[\s\S]*\/runs\/106$/);
  assert([human, pull, other].every((i) => i.state === 'open' && i.comments.length === 0));
});

test('a failed dispatched data deploy opens one incident even when the live build SHA is current', async () => {
  const { watch, records } = harness();
  const old = '2026-12-01T12:00:00Z';
  const expected = '2026-12-02T10:00:00Z';
  const written = Date.parse(expected);
  await watch({ status: 'current', data: assessPublishedData(old, expected, written, now) });
  assert.deepEqual(records, []);
  for (const runId of [102, 102, 103])
    await watch({
      runId,
      status: 'current',
      data: assessPublishedData(old, expected, written, now + 1),
    });
  assert.equal(records.length, 1);
  const [issue] = records;
  assert.equal(issue.title, 'Collector: published-data-mismatch');
  assert.deepEqual([issue.state, issue.comments.length], ['open', 1]);
  await watch({ runId: 104, status: 'current', data: 'unknown' });
  assert.equal(issue.state, 'open');
  await watch({
    runId: 105,
    status: 'current',
    data: assessPublishedData(expected, expected, written, now + 1),
  });
  assert.equal(issue.state, 'closed');
});

test('triage assigns one class by affirmative evidence, not generic failure or a dossier key', async () => {
  for (const [codes, fields, expected] of [
    [['transport-network'], {}, 'transient'],
    [['source-network', 'unexplained-empty'], {}, 'transient'],
    [['source-http-403', 'transition-page-invalid'], {}, 'access-blocked'],
    [['transition-page-invalid'], {}, 'parser-or-layout'],
    [['transport-timeout'], {}, 'transient'],
    [['transport-http-599'], {}, 'transient'],
    [['transport-http-401'], {}, 'access-blocked'],
    [['transport-http-403', 'transport-http-429'], {}, 'access-blocked'],
    [['transport-timeout-429'], {}, 'transient'],
    [['transport-http-429'], {}, 'transient'],
    [['transport-capture'], {}, 'storage-or-publication'],
    [['transport-network', 'baseline-review'], {}, 'baseline-review'],
    [['required-room-missing'], { completeGraph: true }, 'parser-or-layout'],
    [['required-room-missing'], { dossierKey: 'a'.repeat(64) }, 'unknown'],
    [['provider-output-rejected'], {}, 'unknown'],
    [['transport-http-404'], {}, 'unknown'],
  ]) {
    const { records, sync } = harness();
    await sync({ summary: summaryOf(failureFor({ codes, ...fields })) });
    assert.deepEqual(
      records[0].labels,
      ['incident', 'venue:example-hall', expected],
      codes.join(','),
    );
  }
  const { records, sync } = harness();
  await sync({ summary: null, collect: 'failure', deploy: 'skipped' });
  assert.deepEqual(records[0].labels, ['incident', 'unknown']);
  await sync({
    runId: 102,
    summary: null,
    collect: 'failure',
    deploy: 'skipped',
    storageFailure: 'true',
  });
  assert.deepEqual(records[0].labels, ['incident', 'storage-or-publication']);
  const generic = records[0].comments[0].body;
  await sync({
    runId: 103,
    summary: null,
    collect: 'failure',
    deploy: 'skipped',
    storageFailure: 'true',
    failureCode: 'PRIVATE_SCHEMA_ERROR',
  });
  assert.equal(records[0].comments[1].body.replaceAll('103', '102'), generic);
  // The typed refusal also covers the writer before generic storage attestation.
  await sync({
    runId: 104,
    summary: null,
    collect: 'failure',
    deploy: 'skipped',
    failureCode: 'master-unknown-metadata',
  });
  assert.equal(records.length, 1);
  assert.deepEqual(records[0].labels, ['incident', 'storage-or-publication']);
  assert.equal(
    records[0].comments[2].body,
    '<!-- collector-run:104:1 -->\nFailed job: `collect`. Code: `master-unknown-metadata`. State was written by newer code; roll forward to a compatible collector.\n\n<!-- collector-full-run:observe -->\n\nRun: https://github.com/example/r/actions/runs/104',
  );
});

test('parser escalation needs the same exact code and safe identity on distinct observations', async () => {
  for (const [first, second, secondCode, expected] of [
    [
      { adapterVersion: 'html-v2' },
      { adapterVersion: 'html-v2' },
      'scope-unproven',
      'parser-or-layout',
    ],
    [{ adapterVersion: 'html-v2' }, { adapterVersion: 'html-v3' }, 'scope-unproven', 'unknown'],
    [
      { adapterVersion: 'html-v2' },
      { adapterVersion: 'html-v2' },
      'required-detail-failed',
      'unknown',
    ],
    [
      { providerDefinitionSha256: 'd'.repeat(64) },
      { providerDefinitionSha256: 'd'.repeat(64) },
      'scope-unproven',
      'parser-or-layout',
    ],
    [
      { providerDefinitionSha256: 'd'.repeat(64) },
      { providerDefinitionSha256: 'e'.repeat(64) },
      'scope-unproven',
      'unknown',
    ],
    [{}, {}, 'scope-unproven', 'unknown'],
  ]) {
    const { records, seed, sync } = harness();
    const summary = summaryOf(failureFor({ ...first, codes: ['scope-unproven'] }));
    await sync({ summary });
    await sync({ summary, attempt: 2 });
    assert.equal(records[0].labels.at(-1), 'unknown');
    seed('external', { labels: ['keep-me'] });
    records[0].labels.push('keep-me');
    await sync({ runId: 102, summary: summaryOf(failureFor({ ...second, codes: [secondCode] })) });
    assert.deepEqual(
      records[0].labels.toSorted(),
      ['incident', 'venue:example-hall', 'keep-me', expected].sort(),
    );
  }
});

test('persistent parser failure opens an incident without dispatching repair', async () => {
  const { records, sync, dispatches } = harness();
  const summary = summaryOf(failureFor({ adapterVersion: 'html-v2', codes: ['scope-unproven'] }));
  for (const runId of [101, 102, 103]) assert.deepEqual(await sync({ runId, summary }), []);
  assert.equal(records[0].labels.at(-1), 'parser-or-layout');
  assert.deepEqual(dispatches, []);
});

test('scheduled transient incidents dispatch one publication-eligible retry at six hours and close only the recovered provider', async () => {
  const { records, sync, sweep, dispatches, reads } = harness();
  const first = failureFor({ codes: ['transport-http-502'] });
  const second = failureFor(
    { codes: ['generated-transition-venue-rejected-source-timeout'], observations: 0, requests: 0 },
    2,
  );
  const controls = [
    'generated-transition-venue-rejected-timeout',
    'generated-transition-venue-rejected-input-size',
    'generated-transition-venue-rejected-output-size',
    'generated-transition-isolation-failed',
    'provider-output-rejected',
  ].map((code, index) =>
    failureFor({
      providerId: `provider:control-${index}`,
      venueId: `venue:control-${index}`,
      codes: [code],
    }),
  );
  assert.deepEqual(await sync({ summary: summaryOf(first, second, ...controls) }), []);
  assert.deepEqual(
    records.map((issue) => issue.labels.at(-1)),
    ['transient', 'transient', ...controls.map(() => 'unknown')],
  );
  const priorReads = reads.issues;
  for (const schedule of ['0 9 * * 3', '17 6 * * 2', '47 12-22/2 * * 2', '47 0,2 * * 3'])
    await sweep({ schedule });
  for (const options of [{ eventName: 'workflow_dispatch' }, { ref: 'refs/heads/topic' }])
    await sweep(options);
  assert.equal(
    reads.issues,
    priorReads,
    'other schedules and event contexts must not enter the retry sweep',
  );
  await sweep({ hours: 5.999 });
  assert.equal(dispatches.length, 0);
  assert.deepEqual(await sweep(), []);
  assert.deepEqual(await sweep({ hours: 7.4 }), []);
  assert.deepEqual(
    dispatches.map(({ workflow_id, ref, inputs }) => [workflow_id, ref, inputs]),
    [first, second].map((p) => [
      'collector.yml',
      'main',
      {
        mode: 'collect-and-publish',
        venue: p.venueId,
        transient_retry_for: p.providerId,
        defer_publication: 'false',
      },
    ]),
  );
  assert.match(records[0].comments.at(-1).body, /actions\/runs\/901$/);

  await sync({
    runId: 901,
    eventName: 'workflow_dispatch',
    venue: first.venueId,
    summary: summaryOf({ ...first, accepted: true, codes: [] }),
    hours: 6.25,
  });
  await sync({
    runId: 902,
    eventName: 'workflow_dispatch',
    venue: second.venueId,
    summary: summaryOf(second),
    hours: 6.5,
  });
  assert.deepEqual(
    records.map((issue) => issue.state),
    ['closed', 'open', ...controls.map(() => 'open')],
  );
  assert.match(records[0].comments.at(-1).body, /Provider accepted again/);
  await sync({ runId: 103, summary: summaryOf(second), hours: 7 });
  await sweep({ hours: 13 }); // A claim survives even a later scheduled transient on the same open issue.
  assert.equal(dispatches.length, 2);
});

test('an unclaimed transient is still due on a late sweep at 18 hours', async () => {
  const summary = summaryOf(failureFor({ codes: ['transport-timeout-429'] }));
  const { records, sync, sweep, dispatches } = harness();
  await sync({ summary });
  assert.deepEqual(await sweep({ hours: 18, schedule: '30 6,18 * * 0-2,4-6' }), []);
  assert.deepEqual(await sweep({ hours: 36 }), []);
  assert.equal(dispatches.length, 1);
  assert.match(
    records[0].comments.at(-1).body,
    /transient-retry-claimed[\s\S]*actions\/runs\/901$/,
  );
});

test('the latest full failure dispatches one full collection, ahead of venue retries', async () => {
  for (const options of [
    { collect: 'failure', deploy: 'skipped' },
    { collect: 'success', deploy: 'failure' },
  ]) {
    const { records, sync, sweep, dispatches } = harness();
    const fullFailure = { ...options, summary: summaryOf() };
    await sync({
      summary: summaryOf(failureFor({ codes: ['transport-network'] })),
    });
    await sync({ ...fullFailure, runId: 102, eventName: 'workflow_dispatch', hours: 1 });
    await sweep({ hours: 18 });
    assert.deepEqual(
      dispatches.map((d) => d.inputs),
      [{ mode: 'collect-and-publish', defer_publication: 'false' }],
    );
    assert.match(
      records.find((i) => i.title === 'Collector: run-failed').comments.at(-1).body,
      /runs\/102[\s\S]*full collection retry dispatched:.*runs\/901$/,
    );

    // A failed bot retry is not a fresh automatic retry origin, even if the
    // failure moves to a different incident category.
    await sync({
      ...fullFailure,
      runId: 901,
      eventName: 'workflow_dispatch',
      actor: bot.login,
      collect: 'failure',
      deploy: 'skipped',
      failureCode: 'publication-guard-failed',
      hours: 19,
    });
    await sweep({ hours: 26 });
    assert.equal(dispatches.filter((d) => !d.inputs.venue).length, 1);
  }
  const { sync, sweep, dispatches } = harness();
  await sync({ collect: 'failure', deploy: 'skipped', summary: null });
  await sync({ runId: 102, hours: 1, summary: summaryOf() });
  await sweep({ hours: 18 });
  assert.deepEqual(dispatches, []);
});

test('manual and post-merge scoped transients cannot arm a retry; later ineligible results disarm it', async () => {
  const provider = failureFor({ codes: ['transport-network'] });
  const summary = summaryOf(provider);
  for (const changes of [
    { eventName: 'workflow_dispatch' },
    { eventName: 'workflow_dispatch', venue: provider.venueId },
    { eventName: 'workflow_dispatch', venue: provider.venueId, actor: bot.login },
    { attempt: 2 },
    { summary: summaryOf(provider, failureFor({ venueId: provider.venueId }, 1)) },
  ]) {
    const { records, sync, sweep, dispatches } = harness();
    await sync({ summary, ...changes });
    assert.deepEqual(await sweep(), []);
    assert.deepEqual(await sweep({ hours: 12 }), []);
    assert.equal(dispatches.length, 0);
    assert(records.every((issue) => issue.comments.length === 0));
  }
  for (const [fields, overrides] of [
    [{ accepted: true, codes: [] }, {}],
    [{ codes: ['transport-http-403'] }, {}],
    [{}, { eventName: 'workflow_dispatch', venue: provider.venueId }],
    [{}, { attempt: 2 }],
  ]) {
    const { records, sync, sweep, dispatches } = harness();
    await sync({ summary });
    await sync({
      runId: 102,
      summary: summaryOf({ ...provider, ...fields }),
      hours: 1,
      ...overrides,
    });
    await sweep();
    await sweep({ hours: 13 });
    assert.equal(dispatches.length, 0);
    assert.doesNotMatch(records[0].comments.map((c) => c.body).join('\n'), /retry-window-missed/);
  }
});

test('both weekly origins get one venue-only dispatch attempt even if GitHub loses the acknowledgement', async () => {
  const provider = failureFor({ codes: ['transport-network'] });
  const summary = summaryOf(provider);
  for (const origin of [{}, { eventName: 'workflow_dispatch', weekly: 'true' }]) {
    for (const dispatchFailure of [false, true]) {
      const { records, sync, sweep, dispatches, actions } = harness({ dispatchFailure });
      const dispatch = actions.createWorkflowDispatch;
      const commentsAtDispatch = [];
      actions.createWorkflowDispatch = (params) => {
        commentsAtDispatch.push(records[0].comments.map(({ body }) => body));
        return dispatch(params);
      };
      assert.deepEqual(await sync({ ...origin, summary }), []);
      assert.deepEqual(await sweep({ hours: 5.999 }), []);
      assert.equal(dispatches.length, 0);
      assert.deepEqual(
        await sweep(),
        dispatchFailure ? ['transient-retry-dispatch-unconfirmed'] : [],
      );
      assert.deepEqual(await sweep({ hours: 18 }), []);
      assert.deepEqual(
        dispatches.map(({ workflow_id, ref, inputs }) => [workflow_id, ref, inputs]),
        [
          [
            'collector.yml',
            'main',
            {
              mode: 'collect-and-publish',
              venue: provider.venueId,
              transient_retry_for: provider.providerId,
              defer_publication: 'false',
            },
          ],
        ],
      );
      assert.equal(commentsAtDispatch[0].length, 1);
      assert.match(
        commentsAtDispatch[0][0],
        /collector-transient-retry-claimed[^\n]*\nOrigin: .*\/runs\/101$/,
      );
      assert.equal(records[0].comments.length, 1);
      assert.equal(records[0].comments[0].body.includes('/runs/901'), !dispatchFailure);
    }
  }
});

test('the sweep caps its batch without spending unclaimed incidents', async () => {
  const { sync, sweep, dispatches } = harness();
  await sync({
    summary: summaryOf(
      ...Array.from({ length: 33 }, (_, i) =>
        failureFor({
          providerId: `provider:stage-${i}`,
          venueId: `venue:stage-${i}`,
          codes: ['transport-network'],
        }),
      ),
    ),
  });
  assert.deepEqual(await sweep(), ['transient-retry-sweep-limit']);
  assert.equal(dispatches.length, 32);
  assert.deepEqual(await sweep({ hours: 8.1 }), []);
  assert.equal(new Set(dispatches.map((call) => call.inputs.venue)).size, 33);
  assert.equal(dispatches.length, 33);
});

test('only a first-attempt bot retry for one enabled provider can request the ordinary publication', async () => {
  const venue = 'venue:hall',
    provider = 'provider:stage',
    mode = 'collect-and-publish';
  const env = {
    COLLECTION_VENUE: venue,
    COLLECTION_MODE: mode,
    COLLECTION_TRANSIENT_RETRY_FOR: provider,
    GITHUB_REF: 'refs/heads/main',
    GITHUB_RUN_ATTEMPT: '1',
    GITHUB_EVENT_NAME: 'workflow_dispatch',
    GITHUB_ACTOR: 'github-actions[bot]',
  };
  const registry = {
    venues: [{ id: venue, state: 'enabled' }],
    providers: [{ id: provider, venueId: venue, state: 'enabled' }],
  };
  const fields = { venue, mode, transient_retry_for: provider, defer_publication: 'false' };
  const request = (overrides = {}, input = fields, selected = registry) =>
    collectionRequest({ ...env, ...overrides }, selected, () => JSON.stringify({ inputs: input }));
  assert.deepEqual(await request(), { venueIds: [venue] });
  for (const input of [
    { defer_publication: 'true' },
    { baseline_fingerprint: 'a'.repeat(64) },
    { baseline_note: 'map' },
    { transient_retry_for: 'provider:somewhere-else' },
    { venue: '' },
    { mode: 'verify-state' },
  ])
    await assert.rejects(request({}, { ...fields, ...input }), /Invalid transient retry scope/);
  for (const overrides of [
    { GITHUB_RUN_ATTEMPT: '2' },
    { GITHUB_ACTOR: 'maintainer' },
    { GITHUB_EVENT_NAME: 'schedule' },
    { GITHUB_REF: 'refs/tags/main' },
    { COLLECTION_VENUE: '' },
  ])
    await assert.rejects(request(overrides), /Invalid transient retry scope/);
  await assert.rejects(
    request({}, fields, {
      ...registry,
      providers: [...registry.providers, { ...registry.providers[0], id: 'provider:other' }],
    }),
    /Invalid transient retry scope/,
  );
});

test('skipped or unknown run evidence does not clear failure or stale data incidents', async () => {
  const { records, seed, sync } = harness();
  for (const code of ['run-failed', 'published-data-stale']) seed(`run:${code}`);
  const summary = JSON.stringify({ schemaVersion: 1, providers: [] });
  for (const inputs of [
    { deploy: 'skipped', publishedAt: 'unknown' },
    { deploy: 'unknown', publishedAt: '2026-12-03T12:00:00Z' },
    { deploy: 'cancelled', publishedAt: '2026-11-31T12:00:00Z' },
  ])
    assert.deepEqual(await sync({ summary, ...inputs }), ['published-freshness-unavailable']);
  assert.deepEqual(
    records.map((i) => [i.state, i.comments.length]),
    Array(2).fill(['open', 0]),
  );
});

test('venue dispatch touches only the one requested provider and never reads site freshness', async () => {
  const { records, reads, seed, sync } = harness();
  const runIssue = seed('run:run-failed');
  const other = seed('provider:evening');
  const scoped = { eventName: 'workflow_dispatch', venue: 'venue:example-studio' };
  assert.deepEqual(await sync({ ...scoped, collect: 'failure', deploy: 'skipped' }), []);
  const provider = records[2];
  assert.equal(provider.title, 'Collector: provider:studio rejected');
  assert.deepEqual(await sync({ ...scoped, runId: 102 }), []);
  assert.equal(provider.comments.length, 1);
  assert.deepEqual(await sync({ ...scoped, runId: 103, summary: recovered }), [
    'incident-venue-scope-unproven',
  ]);
  assert.equal(provider.state, 'open');
  assert.deepEqual(await sync({ ...scoped, venue: 'venue:example-hall' }), [
    'incident-venue-scope-unproven',
  ]);
  const cleared = JSON.parse(recovered);
  cleared.providers.push({
    providerId: 'provider:studio',
    venueId: 'venue:example-studio',
    accepted: true,
    codes: [],
    observations: 9,
    requests: 2,
  });
  assert.deepEqual(await sync({ ...scoped, runId: 104, summary: JSON.stringify(cleared) }), []);
  assert.equal(provider.state, 'closed');
  assert.deepEqual(
    [runIssue, other].map((i) => [i.state, i.comments.length]),
    [
      ['open', 0],
      ['open', 0],
    ],
  );
  assert.equal(records.length, 3);
  assert.equal(reads.site, 0);
});

test('ineligible events, refs and dispatch modes cannot read evidence or write issues', async () => {
  const { records, reads, sync } = harness();
  for (const inputs of [
    { eventName: 'workflow_dispatch', mode: 'rollback-publication' },
    { eventName: 'workflow_dispatch', mode: 'verify-state' },
    { eventName: 'workflow_dispatch', mode: '' },
    { eventName: 'workflow_dispatch', mode: 'COLLECT-AND-PUBLISH' },
    { eventName: 'workflow_dispatch', ref: 'refs/heads/topic' },
    { eventName: 'workflow_dispatch', ref: 'refs/heads/Main' },
    { eventName: 'workflow_dispatch', ref: 'refs/tags/main' },
    { eventName: 'pull_request' },
    { ref: 'refs/heads/topic' },
  ])
    assert.deepEqual(await sync({ collect: 'failure', ...inputs }), []);
  assert.deepEqual(await sync({ eventName: 'workflow_dispatch', venue: 'venue:bad\nPRIVATE' }), [
    'incident-venue-invalid',
  ]);
  assert.deepEqual(reads, { issues: 0, summary: 0, site: 0 });
  assert.deepEqual(records, []);
});

test('legacy bot markers are reused and cleared; human, PR, and non-leading lookalikes are untouched', async () => {
  const { records, seed, sync } = harness();
  const human = { login: 'maintainer' };
  const older = seed('run:88:run-failed');
  const newer = seed('run:89:run-failed');
  const untouched = [
    seed('run:run-failed', { user: human }),
    seed('run:99:run-failed', { user: human }),
    seed('run:87:run-failed', { pull_request: {} }),
    seed('run:run-failed', {
      body: 'Not an incident\n<!-- collector-incident:run:run-failed -->\n',
    }),
    seed('provider:evening', { user: human }),
  ];
  assert.deepEqual(await sync({ collect: 'failure', deploy: 'skipped', summary: null }), []);
  assert.equal(records.length, 7);
  assert.equal(older.comments.length + newer.comments.length, 1);
  assert.deepEqual(await sync({ runId: 102, summary: recovered }), []);
  assert.deepEqual([older.state, newer.state], ['closed', 'closed']);
  for (const issue of [older, newer]) assert.match(issue.comments.at(-1).body, /both succeeded/);
  assert(untouched.every((issue) => issue.state === 'open' && issue.comments.length === 0));
});

test('missing, invalid and unrelated data never closes an incident or appears in a write', async () => {
  const { records, sync } = harness();
  await sync();
  assert.deepEqual(await sync({ runId: 102, summary: null }), ['incident-summary-missing']);
  const input = JSON.parse(recovered);
  input.providers[1].codes = ['https://private.invalid?token=PRIVATE_BODY'];
  assert.deepEqual(
    await sync({
      runId: 102,
      summary: JSON.stringify(input),
      deploy: 'skipped',
      publishedAt: 'unknown',
    }),
    ['published-freshness-unavailable', 'incident-summary-invalid'],
  );
  assert.deepEqual(
    records.map((i) => [i.state, i.comments.length]),
    [
      ['open', 0],
      ['open', 0],
    ],
  );
  input.providers[1].codes = ['field-regression'];
  input.rawBody = 'PRIVATE_BODY';
  input.providers[0].message = 'PRIVATE_MESSAGE';
  assert.deepEqual(await sync({ runId: 102, summary: JSON.stringify(input) }), []);
  assert.doesNotMatch(JSON.stringify(records), /PRIVATE|private\.invalid/);
});
