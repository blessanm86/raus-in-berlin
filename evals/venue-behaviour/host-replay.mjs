import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { COMPILER_VERSION } from '../../apps/event-collector/dist/maintenance/compiler-pin.js';
import {
  hostedTransitionUnavailable,
  GeneratedTransitionIsolationError,
} from '../../apps/event-collector/dist/maintenance/hosted-transition.js';
import {
  createHostedVenueIsolation,
  matchesVenueCompiler,
} from '../../apps/event-collector/dist/maintenance/isolation.js';
import {
  ReplayInputSchema,
  VenueBundleResponseSchema,
} from '../../apps/event-collector/dist/maintenance/venue-contract.js';
import { createGeneratedAdapter } from '../../apps/event-collector/dist/maintenance/venue-runtime.js';
import { SourceError } from '../../apps/event-collector/dist/sources/transport.js';
import { sha256 } from './prepare.mjs';

export async function replay(candidate, oracle, inputs) {
  let bundle;
  try {
    bundle = VenueBundleResponseSchema.safeParse(JSON.parse(candidate));
  } catch {
    return { error: 'invalid-bundle-json' };
  }
  if (!bundle.success) return { error: 'bundle-schema-rejected' };
  const { registry, parser } = bundle.data;
  const [source] = registry.sources;
  const slug = oracle.slug ?? 'frannz-club';
  const entries = oracle.entries ?? [oracle.entry];
  if (
    bundle.data.slug !== slug ||
    bundle.data.providerId !== `provider:${slug}` ||
    registry.sources.length !== 1 ||
    (oracle.source && source.id !== oracle.source) ||
    !isDeepStrictEqual([...source.entryUrls].sort(), [...entries].sort())
  )
    return { error: 'unexpected-provider-or-source' };

  const runtime = await hostedTransitionUnavailable();
  if (runtime) return { error: runtime, unavailable: true };
  const isolation = createHostedVenueIsolation();
  const proof = await isolation.verify();
  if (!proof.verified) return { error: proof.code, unavailable: true };
  const compiler = fileURLToPath(
    new URL(
      `../../node_modules/.pnpm/@typescript+typescript-linux-x64@${COMPILER_VERSION}/node_modules/@typescript/typescript-linux-x64/lib`,
      import.meta.url,
    ),
  );
  const candidateHash = sha256(parser.code);
  const compiled = await isolation.compileTransition(
    { ...parser, sha256: candidateHash },
    compiler,
    undefined,
    undefined,
    bundle.data.format,
  );
  if (compiled.status !== 'passed')
    return { error: `compile:${compiled.code}`, unavailable: compiled.status === 'unavailable' };
  if (
    compiled.candidateHash !== candidateHash ||
    compiled.compilerVersion !== COMPILER_VERSION ||
    !matchesVenueCompiler(proof.image, proof.architecture, compiled.compilerFilesHash)
  )
    return { error: 'compiler-pin-mismatch', unavailable: true };

  // The host parses only bundle JSON. Never import candidate modules or run their tests.
  const adapter = createGeneratedAdapter(bundle.data);
  const outcomes = [];
  for (const raw of inputs) {
    const input = ReplayInputSchema.parse(raw);
    const responses = new Map(
      input.responses.map((response) => [response.requestedUrl ?? response.url, response]),
    );
    if (
      responses.size !== input.responses.length ||
      input.responses.some((response) => sha256(response.body) !== response.captureHash)
    )
      throw Error('Unexpected frozen response');
    const requested = [];
    let unknownRequest = false;
    let outcome;
    try {
      outcome = await adapter.collect(
        { runId: input.runId, scope: input.scope },
        {
          clock: () => input.referenceTime,
          transport: {
            async get(url, _signal, budget, representation) {
              const response = responses.get(url);
              if (
                !response ||
                requested.includes(url) ||
                representation !== response.representation
              ) {
                unknownRequest = true;
                requested.push(url);
                throw new SourceError('policy', 'No frozen response for this request');
              }
              requested.push(url);
              budget.remainingRequests -= response.attempts ?? 1;
              return {
                ...response,
                body: Buffer.from(response.body),
                attempts: response.attempts ?? 1,
                capture: {
                  sha256: response.captureHash,
                  bodyPath: 'unused',
                  provenancePath: 'unused',
                },
              };
            },
          },
        },
      );
    } catch (error) {
      if (error instanceof GeneratedTransitionIsolationError)
        return { error: 'transition-failed-in-isolation' };
      throw error;
    }
    const result = outcome.sources[0];
    outcomes.push({
      disposition: outcome.disposition,
      requests: requested.length,
      requested,
      unknownRequest,
      drops: result.diagnostics.filter((diagnostic) => diagnostic.code.startsWith('row-dropped-'))
        .length,
      rows: result.observations.map(({ identity, eventUrl, facts }) => [
        oracle.slug === 'urban-spree' ? eventUrl : identity.nativePerformanceId,
        facts.schedule.show?.localDate,
        facts.schedule.show?.localTime,
        facts.title,
      ]),
    });
  }
  return { outcomes };
}
