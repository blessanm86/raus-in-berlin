import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RunIdSchema } from '@raus-in-berlin/events';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { home, syntheticBundle } from '../acceptance/fixtures/venue-machine.mjs';
import { ReplayInputSchema, VenueBundleResponseSchema } from '../src/maintenance/venue-contract.js';
import { stageVenueEngine } from '../src/maintenance/venue-engine.js';
import { stageVenueParsing } from '../src/maintenance/venue-parsing-stage.js';
import { graphWrapper } from '../src/maintenance/venue-replay.js';
import { createVenueAdapter } from '../src/maintenance/venue-runtime.js';
import { SourceTransport } from '../src/sources/transport.js';

// Checked-in synthetic parser only, never an installed venue parser.
const code = `/** @param {TransitionInput} input @param {TransitionHelpers} helpers @returns {TransitionResult} */
export function transition({ context, response, state }, helpers) {
  const data = JSON.parse(response.body);
  const detail = context.kind === 'detail';
  if (context.referenceTime !== '2026-11-20T18:59:57.000Z') throw Error('scope-clock-changed');
  if (detail && !response.url.endsWith('/' + data.id)) throw Error('wrong-detail-identity');
  const start = helpers.resolveBerlinCivilTime('2026-11-20', '20:00').instant;
  const started = detail && start && (data.force ||
    (response.fetchedAt && Date.parse(start) <= Date.parse(response.fetchedAt)));
  return { state, page: {
    rows: detail ? started ? [] : [{ title: '', nativeId: data.id, locator: '#detail',
      eventUrl: response.url, room: 'location:synthetic', show: { date: '2026-11-20', time: '20:00' } }]
      : [1,2,3,4,5].map(n => ({ title: 'Confirmed ' + n, nativeId: 'event-' + n, locator: '#row-' + n,
        show: { date: '2026-11-20', time: '21:00' }, room: 'location:synthetic', eventUrl: response.url + '/' + n })),
    links: detail ? [] : data.ids.map((/** @type {string} */ id) => ({
      url: response.url + '/' + id, kind: 'detail', representation: 'json', reason: 'selected-detail' })),
    ...(started && start ? { detailStartedAt: start } : {}),
    termination: detail ? null : 'source-end', hydrationMatched: true, scopeProven: true,
    emptyEvidence: false, locationIds: ['location:synthetic'], evidenceLocator: detail ? '#detail' : '#listing',
  } };
}`;
const raw = syntheticBundle();
const bundle = VenueBundleResponseSchema.parse({
  ...raw,
  format: 'row-facts-v2',
  parser: { language: 'javascript-module', code },
  contract: {
    ...raw.contract,
    sources: [
      {
        ...raw.contract.sources[0]!,
        detailTriggers: [{ id: 'selected-detail', when: 'listed detail' }],
      },
    ],
  },
});
const { transition } = await import(
  /* @vite-ignore */ `data:text/javascript,${encodeURIComponent(code)}`
);
const adapter = createVenueAdapter(bundle, transition);
const referenceTime = '2026-11-20T18:59:57.000Z';
const listingTime = '2026-11-20T18:59:58.000Z';
const future = '2026-11-20T18:59:59.999Z';
const equality = '2026-11-20T19:00:00.000Z';
const crossed = '2026-11-20T19:00:00.001Z';
const request = {
  runId: RunIdSchema.parse('run:detail-clock'),
  scope: { kind: 'date-bounded', from: '2026-11-20', to: null },
} as const;
let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'detail-clock-'));
  await stageVenueParsing(dir);
  await stageVenueEngine(dir);
  await writeFile(join(dir, 'graph.mjs'), graphWrapper(code, bundle));
});
afterAll(async () => rm(dir, { recursive: true, force: true }));

it.each([
  ['future', future, 'accepted', 'row-dropped-missing-title'],
  ['equality', equality, 'accepted', null],
  ['crossed', crossed, 'accepted', null],
  ['identity', crossed, 'quarantined', 'wrong-detail-identity'],
  ['transport', crossed, 'quarantined', 'source-http-404'],
  ['aggregate', future, 'quarantined', 'row-dropped-missing-title'],
  ['premature', future, 'quarantined', 'detail-start-proof-invalid'],
  ['standalone', crossed, 'accepted', null],
] as const)(
  '%s detail: native and offline results match',
  async (id, fetchedAt, disposition, diagnostic) => {
    const captureRoot = join(dir, id);
    const visits: string[] = [];
    const ids = id === 'aggregate' ? ['a', 'b'] : ['a'];
    let clock = Date.parse(referenceTime);
    const transport = new SourceTransport({
      runId: request.runId,
      captureRoot,
      allowedHosts: ['official.example'],
      now: () => clock,
      fetch: async (requestUrl) => {
        const url = String(requestUrl);
        visits.push(url);
        const body =
          url === home
            ? { ids }
            : {
                id: id === 'identity' ? 'mismatch' : url.split('/').at(-1),
                force: id === 'premature',
              };
        const stream = new ReadableStream(
          {
            pull(controller) {
              // Advance after headers, at body consumption. A header-time clock gives the wrong answer.
              clock = Date.parse(url === home ? listingTime : fetchedAt);
              controller.enqueue(Buffer.from(JSON.stringify(body)));
              controller.close();
            },
          },
          { highWaterMark: 0 },
        );
        return new Response(stream, {
          status: id === 'transport' && url !== home ? 404 : 200,
          headers: { 'content-type': 'application/json', date: 'Fri, 20 Nov 2026 23:59:59 GMT' },
        });
      },
    });
    const finishedAt = '2026-11-20T19:00:01.000Z';
    const result = await adapter.collect(request, {
      ...(id === 'standalone' ? {} : { referenceTime }),
      clock: () => new Date(clock).toISOString(),
      transport: {
        async get(...args) {
          try {
            return await transport.get(...args);
          } finally {
            // The last request returns after its body and sidecar have been captured.
            if (visits.length === ids.length + 1) clock = Date.parse(finishedAt);
          }
        },
      },
    });
    const source = result.sources[0]!;
    expect(source.startedAt).toBe(referenceTime);
    expect(source.finishedAt).toBe(id === 'standalone' ? referenceTime : finishedAt);
    expect(result.finishedAt).toBe(finishedAt);
    expect(visits).toEqual([home, ...ids.map((key) => `${home}/${key}`)]);
    expect(result.disposition).toBe(disposition);
    expect(source.observations).toHaveLength(5);
    expect(
      source.observations.every(
        (o) => o.lastConfirmedAt === referenceTime && o.facts.notices.length === 0,
      ),
    ).toBe(true);
    expect(
      source.diagnostics.map((d) => d.code).filter((key) => key.startsWith('row-dropped-')),
    ).toEqual(diagnostic === 'row-dropped-missing-title' ? Array(ids.length).fill(diagnostic) : []);
    if (diagnostic) expect(source.diagnostics.map((d) => d.code)).toContain(diagnostic);

    const captures = join(captureRoot, 'runs', 'detail-clock');
    const responses = await Promise.all(
      (await readdir(captures)).map(async (file) => {
        const capture = JSON.parse(await readFile(join(captures, file), 'utf8'));
        const body = await readFile(join(captureRoot, 'sha256', capture.sha256), 'utf8');
        expect(capture.capturedAt).toBe(capture.requestedUrl === home ? listingTime : fetchedAt);
        return {
          url: capture.finalUrl,
          body,
          status: capture.status,
          contentType: capture.contentType,
          captureHash: capture.sha256,
          representation: 'json',
          fetchedAt: capture.capturedAt,
        };
      }),
    );
    const input = ReplayInputSchema.parse({
      ...request,
      sourceId: source.sourceId,
      referenceTime,
      previous: null,
      responses,
    });
    const replay = JSON.parse(
      execFileSync(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          `
    import {createHash} from 'node:crypto';
    import {parse} from './graph.mjs';
    console.log(JSON.stringify(await parse({body:process.argv[1],hash:text=>createHash('sha256').update(text).digest('hex')})));
  `,
          JSON.stringify(input),
        ],
        { cwd: dir, encoding: 'utf8' },
      ),
    );
    // Frozen graph replay has no live completion time; every other field must match.
    expect({
      ...source,
      adapterVersion: replay.source.adapterVersion,
      finishedAt: referenceTime,
    }).toEqual(replay.source);
  },
);
