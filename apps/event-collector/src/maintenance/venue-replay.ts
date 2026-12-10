import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { canonical, digest, type MaintenanceStore } from './candidates.js';
import {
  createHostedVenueIsolation,
  createParserIsolation,
  type IsolationConfig,
} from './isolation.js';
import {
  CoverageContractSchema,
  ReplayGraphManifestSchema,
  ReplayInputSchema,
  VenueBundleResponseSchema,
  VenueReplaySuiteSchema,
  venueHash,
} from './venue-contract.js';
import { VENUE_ENGINE_SOURCE, venueEngineHash } from './venue-engine.js';
import { generatedRuntimeContractHash } from './venue-runtime.js';
import { venueParsingClosureHash } from './venue-parsing-stage.js';
import { MAX_VENUE_GRAPH_BYTES, venueResponseLimit } from './venue-response-limit.js';
const pin = z.strictObject({ sha256: venueHash, bytes: z.number().int().nonnegative() });
export const VenueReplayReportSchema = z.strictObject({
  schemaVersion: z.literal(1),
  kind: z.literal('venue-graph-replay'),
  bundleHash: venueHash,
  suiteHash: venueHash,
  engineHash: venueHash,
  runtimeContractHash: venueHash,
  helperClosureHash: venueHash.optional(),
  parserHash: venueHash,
  wrapperHash: venueHash,
  isolation: z.json(),
  compilation: z.json(),
  outcome: z.enum(['passed', 'rejected', 'unavailable']),
  results: z.array(
    z.strictObject({
      id: z.string(),
      passed: z.boolean(),
      status: z.string(),
      expectedHash: venueHash.nullable(),
      actualHash: venueHash.nullable(),
    }),
  ),
});
function decodeReplayInput(body: string) {
  const raw: unknown = JSON.parse(body);
  const manifest = ReplayGraphManifestSchema.safeParse(raw);
  return manifest.success
    ? { input: manifest.data, externalPages: true as const }
    : { input: ReplayInputSchema.parse(raw), externalPages: false as const };
}
/** Original graph inputs enter the container; expected facts and hashes remain host-side. */
export async function freezeVenueReplaySuite(store: MaintenanceStore, raw: unknown) {
  const suite = VenueReplaySuiteSchema.parse(raw),
    bundle = await store.load(suite.bundleHash, VenueBundleResponseSchema);
  const bodies = new Map<string, Set<string>>();
  const sources = new Map<string, string>();
  for (const item of suite.cases) {
    const bytes = await store.blob(item.inputHash),
      { input } = decodeReplayInput(bytes.toString());
    const source = bundle.registry.sources.find((s) => s.id === input.sourceId);
    if (!source) throw Error('Unknown replay source');
    sources.set(item.id, source.id);
    let total = 0;
    for (const response of input.responses) {
      const body =
        'body' in response ? Buffer.from(response.body) : await store.blob(response.captureHash);
      if (digest(body) !== response.captureHash) throw Error('Capture mismatch');
      total += body.length;
      if (body.length > venueResponseLimit(source.id) || total > MAX_VENUE_GRAPH_BYTES)
        throw Error('Replay graph byte cap exceeded');
      for (const address of [response.url, response.requestedUrl ?? response.url]) {
        const url = new URL(address);
        if (
          !['https:', 'http:'].includes(url.protocol) ||
          url.port ||
          url.username ||
          url.password ||
          !source.allowedHosts.includes(url.hostname) ||
          [...url.searchParams.keys()].some((k) =>
            /token|secret|password|signature|api.?key|authorization|cookie/i.test(k),
          )
        )
          throw Error('Unapproved replay source URL');
      }
    }
    bodies.set(item.id, new Set(input.responses.map((r) => r.captureHash)));
    if (
      item.expectation.kind === 'value' &&
      (item.expectation.value.source.sourceId !== input.sourceId ||
        item.expectation.value.source.runId !== input.runId ||
        canonical(item.expectation.value.source.requestedScope) !== canonical(input.scope))
    )
      throw Error('Replay expected context mismatch');
  }
  const training = suite.cases.filter((c) => c.split === 'training');
  if (
    suite.cases.some(
      (c) =>
        c.split === 'held-out' &&
        training.some((t) => [...bodies.get(t.id)!].some((h) => bodies.get(c.id)!.has(h))),
    )
  )
    throw Error('Source-body train/held-out overlap');
  for (const source of bundle.registry.sources)
    for (const split of ['training', 'held-out', 'changed-layout', 'previous-good']) {
      if (
        !suite.cases.some(
          (item) =>
            item.split === split &&
            sources.get(item.id) === source.id &&
            (split === 'changed-layout' || item.expectation.value.source.status === 'success'),
        )
      )
        throw Error('Every source needs every regression split');
    }
  return store.save(VenueReplaySuiteSchema, suite);
}
export function graphWrapper(parserCode: string, bundle: unknown) {
  const artifact = VenueBundleResponseSchema.parse(bundle);
  return `${parserCode}\nconst __drive=${VENUE_ENGINE_SOURCE};\n/** @param {any} input */\nexport async function parse(input){const scenario=JSON.parse(input.body);const bundle=JSON.parse(${JSON.stringify(canonical({ format: artifact.format, registry: artifact.registry, contract: artifact.contract }))});const source=bundle.registry.sources.find(s=>s.id===scenario.sourceId);const contract=bundle.contract.sources.find(s=>s.sourceId===scenario.sourceId);const used=new Set();const result=await __drive({source,format:bundle.format,registeredLocations:bundle.registry.locations,runId:scenario.runId,scope:scenario.scope,referenceTime:scenario.referenceTime,previous:scenario.previous,contract:{...contract,initialState:bundle.contract.initialState,stateBytes:bundle.contract.stateBytes}},transition,async request=>{const index=scenario.responses.findIndex((r,i)=>!used.has(i)&&(r.requestedUrl??r.url)===request.url&&r.representation===request.representation);if(index<0)throw Error('missing-frozen-response');used.add(index);const response=scenario.responses[index];return input.readPage?{...response,body:await input.readPage(index)}:response;},input.hash);if(used.size!==scenario.responses.length)throw Error('unused-required-response');return result;}\n`;
}
export async function replayVenueBundle(
  store: MaintenanceStore,
  options: {
    bundleHash: string;
    suiteHash: string;
    compilerDirectory: string;
    isolation?: IsolationConfig;
    hosted?: true;
    signal?: AbortSignal;
  },
) {
  const suite = await store.load(options.suiteHash, VenueReplaySuiteSchema),
    bundle = await store.load(options.bundleHash, VenueBundleResponseSchema);
  if (suite.bundleHash !== options.bundleHash) throw Error('Suite/bundle mismatch');
  if ((await freezeVenueReplaySuite(store, suite)) !== options.suiteHash)
    throw Error('Suite reconstruction mismatch');
  const engineHash = venueEngineHash(),
    helperClosureHash = venueParsingClosureHash(),
    runtimeContractHash = generatedRuntimeContractHash(helperClosureHash);
  const wrapper = graphWrapper(bundle.parser.code, bundle),
    parserHash = digest(bundle.parser.code),
    wrapperHash = digest(wrapper),
    isolation = options.hosted
      ? createHostedVenueIsolation()
      : createParserIsolation(options.isolation),
    verified = await isolation.verify(options.signal);
  const results: z.infer<typeof VenueReplayReportSchema>['results'] = [];
  let compilation: unknown = null,
    outcome: 'passed' | 'rejected' | 'unavailable' = verified.verified ? 'rejected' : 'unavailable';
  if (verified.verified) {
    compilation = await isolation.compileTransition(
      { language: 'javascript-module', code: bundle.parser.code, sha256: parserHash },
      options.compilerDirectory,
      options.signal,
      undefined,
      bundle.format,
    );
    if ((compilation as { status: string }).status === 'passed') {
      for (const item of suite.cases) {
        const body = (await store.blob(item.inputHash)).toString();
        const { input, externalPages } = decodeReplayInput(body);
        const actual = await isolation.executeGraphDigest(
          {
            schemaVersion: 1,
            artifact: { language: 'javascript-module', code: wrapper, sha256: wrapperHash },
            fixtures: [{ id: item.id, body, sha256: item.inputHash }],
          },
          options.signal,
          helperClosureHash,
          engineHash,
          externalPages
            ? {
                sourceId: input.sourceId,
                hashes: input.responses.map((response) => response.captureHash),
                read: store.blob,
              }
            : undefined,
        );
        const expected = digest(canonical(item.expectation.value));
        const actualHash =
          actual.status === 'accepted' ? actual.value.results[0]!.value.sha256 : null;
        results.push({
          id: item.id,
          passed: actual.status === 'accepted' && actualHash === expected,
          status: actual.status,
          expectedHash: expected,
          actualHash,
        });
      }
      outcome = results.some((r) => r.status === 'unavailable')
        ? 'unavailable'
        : results.length === suite.cases.length && results.every((r) => r.passed)
          ? 'passed'
          : 'rejected';
    } else if ((compilation as { status: string }).status === 'unavailable')
      outcome = 'unavailable';
  }
  return store.save(VenueReplayReportSchema, {
    schemaVersion: 1,
    kind: 'venue-graph-replay',
    bundleHash: options.bundleHash,
    suiteHash: options.suiteHash,
    engineHash,
    runtimeContractHash,
    helperClosureHash,
    parserHash,
    wrapperHash,
    isolation: verified,
    compilation,
    outcome,
    results,
  });
}
