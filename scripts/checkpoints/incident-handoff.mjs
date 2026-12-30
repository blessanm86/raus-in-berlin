import {
  ReplayGraphManifestSchema,
  ReplayInputSchema,
} from '../../apps/event-collector/dist/maintenance/venue-contract.js';
import { canonical, digest } from '../../apps/event-collector/dist/maintenance/venue-data.js';
import { stableJson } from '../../apps/event-collector/dist/storage/master.js';
import { incidentRequestUrl } from '../collection/incident-evidence.mjs';
import { readFailedReplayInputs } from './failed-replay.mjs';
import { readOrdinaryIncidentEvidence } from './ordinary-incident-evidence.mjs';
import { captureRoot, requireFact } from './retained-evidence.mjs';

const representations = new Map([
  ['text/html', 'html'],
  ['application/json', 'json'],
  ['application/json,text/html,text/plain;q=0.9', null],
]);

/** Supply a fresh readIncidentRouting result and independently trusted
 * origin/checkpoint pins. Keep both results private; only authorInput is for the
 * author. The verifier must still supply its own suite, holdouts and candidate. */
export async function readIncidentHandoff({
  store,
  scratch,
  now,
  budget,
  origin,
  routing,
  providerId,
  checkpointKind = 'sealed-replay',
}) {
  requireFact(
    Number.isSafeInteger(origin?.workflowRun) &&
      origin.workflowRun > 0 &&
      routing?.mode === 'report-only' &&
      routing.repairAuthorized === false &&
      routing.originEvidence === 'verified-summary' &&
      routing.attempt === 1 &&
      routing.run === origin.workflowRun &&
      routing.headSha === origin.headSha &&
      routing.collectorRunId === origin.runId,
    'Incident routing does not match the pinned first attempt',
  );
  const rows = (routing.routes ?? []).filter((row) => row.providerId === providerId);
  const [route] = rows;
  requireFact(
    rows.length === 1 &&
      route.routeAtRun === 'investigate-isolated' &&
      route.requests === 1 &&
      route.current?.issueState === 'open' &&
      route.current.latestObservationVerified === true &&
      Number.isSafeInteger(route.current.issue) &&
      route.current.issue > 0 &&
      !Object.hasOwn(route.current, 'supersededByAcceptedRun'),
    'Incident has no current isolated route',
  );

  requireFact(
    ['sealed-replay', 'ordinary'].includes(checkpointKind),
    'Unknown incident checkpoint kind',
  );
  let report, previous, native, bytes, corroboration;
  if (checkpointKind === 'ordinary') {
    ({
      report,
      previous,
      native,
      body: bytes,
      corroboration,
    } = await readOrdinaryIncidentEvidence({
      store,
      origin,
      now,
      budget,
      providerId,
      sourceId: route.sourceId,
    }));
  } else {
    const recovered = await readFailedReplayInputs({
      store,
      scratch,
      now,
      budget,
      runId: origin.runId,
      manifestSha256: origin.manifestSha256,
    });
    requireFact(
      recovered?.binding.schemaVersion === 2 &&
        recovered.binding.sourceCommit === origin.headSha &&
        (recovered.binding.workflowRun === undefined ||
          recovered.binding.workflowRun === origin.workflowRun),
      'Incident has no pinned replay with prior context',
    );
    const graphs = recovered.binding.graphs.filter((graph) => graph.providerId === providerId);
    const [graph] = graphs;
    requireFact(
      graphs.length === 1 &&
        graph.requests.length === 1 &&
        graph.sourceId === route.sourceId &&
        graph.adapterVersion === route.adapterVersion,
      'Route does not identify the exact reported source failure',
    );
    const [request] = graph.requests;
    report = recovered.report;
    previous = recovered.previousBySource.get(`${providerId}/${graph.sourceId}`);
    native = JSON.parse(recovered.contents.get(request.sidecar));
    bytes = recovered.contents.get(`${captureRoot}/sha256/${request.bodySha256}`);
  }
  const { startedAt, finishedAt, registry, results } = report.collection;
  const provider = results.find((row) => row.providerId === providerId);
  const definition = registry.providers.find((row) => row.id === providerId);
  const [failure] = provider?.sources ?? [];
  const [diagnostic] = failure?.diagnostics ?? [];
  const firstEvidence = diagnostic?.evidence.find(
    (row) => row.sourceId === route.sourceId && row.runId === origin.runId,
  );
  const source = registry.sources.find((row) => row.id === route.sourceId);
  requireFact(
    provider?.sources.length === 1 &&
      definition?.sourceIds.length === 1 &&
      definition.sourceIds[0] === route.sourceId &&
      failure.sourceId === route.sourceId &&
      source?.adapterVersion === route.adapterVersion &&
      failure.adapterVersion === route.adapterVersion &&
      diagnostic &&
      diagnostic.code === route.firstDiagnostic &&
      firstEvidence &&
      firstEvidence.captureHash === route.captureReference &&
      failure.runId === origin.runId &&
      failure.startedAt === startedAt &&
      Date.parse(failure.finishedAt) <= Date.parse(finishedAt) &&
      stableJson(failure.requestedScope) === stableJson(provider.requestedScope),
    'Route does not identify the exact reported source failure',
  );

  requireFact(
    previous === null ||
      (previous?.sourceId === route.sourceId &&
        previous.status === 'success' &&
        previous.adapterVersion === route.adapterVersion &&
        previous.runId !== origin.runId &&
        Date.parse(previous.finishedAt) <= Date.parse(startedAt) &&
        stableJson(previous.requestedScope) === stableJson(failure.requestedScope)),
    'Incident prior is not an earlier exact-scope accepted outcome',
  );

  const url = URL.parse(native.finalUrl);
  const authorUrl = incidentRequestUrl(native.finalUrl);
  requireFact(
    native.sha256 === route.captureReference &&
      native.finalUrl === firstEvidence.url &&
      native.status === 200 &&
      native.status === route.httpStatus &&
      representations.has(native.requestAccept) &&
      authorUrl &&
      source.allowedHosts.includes(url.hostname) &&
      stableJson(native.sourceRuntime) === stableJson(report.sourceRuntime) &&
      Object.keys(native.safePaginationHeaders ?? {}).every((key) =>
        ['link', 'x-wp-total', 'x-wp-totalpages'].includes(key),
      ),
    'Incident response does not match the captured successful request',
  );
  const body = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  const input = ReplayInputSchema.parse({
    sourceId: route.sourceId,
    runId: origin.runId,
    scope: failure.requestedScope,
    referenceTime: startedAt,
    previous,
    responses: [
      {
        url: native.finalUrl,
        requestedUrl: native.requestedUrl,
        status: native.status,
        representation: representations.get(native.requestAccept),
        contentType: native.contentType,
        captureHash: native.sha256,
        attempts: native.attempts,
        fetchedAt: native.capturedAt,
        safePaginationHeaders: native.safePaginationHeaders,
        body,
      },
    ],
  });
  const [{ body: _body, ...response }] = input.responses;
  const manifest = ReplayGraphManifestSchema.parse({ ...input, responses: [response] });
  return {
    authorInput: {
      sourceId: input.sourceId,
      scope: input.scope,
      referenceTime: input.referenceTime,
      diagnostic: diagnostic.code,
      response: { url: authorUrl, contentType: response.contentType, body },
    },
    verifier: {
      input: manifest,
      expectedFailure: failure,
      coldEvidenceHash: digest(canonical({ input: manifest, expectedFailure: failure })),
      body: Buffer.from(bytes),
      ...(checkpointKind === 'ordinary' && { report: provider }),
      ...(corroboration && { corroboration }),
    },
  };
}
