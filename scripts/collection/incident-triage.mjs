const access = /^(?:transport|source)-(?:http|timeout)-(?:401|403)$/;
const rateLimited = /^(?:transport|source)-(?:http|timeout)-429$/;
// A generated source deadline is venue-scoped only after successful isolation cleanup.
const transient =
  /^(?:(?:transport|source)-(?:network|timeout(?:-5\d\d)?|http-5\d\d)|generated-transition-venue-rejected-source-timeout)$/;
const storage = new Set(['transport-capture', 'source-capture', 'source-baseline-unavailable']);
export const validTraceId = (value) =>
  typeof value === 'string' &&
  value.length === 32 &&
  /^[a-f0-9]{32}$/.test(value) &&
  value !== '0'.repeat(32);
const parser = new Set([
  'invalid-calendar-layout',
  'invalid-source-layout',
  'missing-description-layout',
  'missing-detail-layout',
  'unsupported-selector-coverage-shape',
  'pagination-loop',
  'repeated-page',
  'unexplained-empty',
  'required-room-missing',
  'required-source-missing',
  'required-detail-failed',
  'scope-unproven',
  'terminal-scope-unproven',
  'unproven-termination',
  'hydration-mismatch',
  'discovery-cap',
  'request-cap',
  'api-programme-closure-incomplete',
  'calendar-closure-incomplete',
  'calendar-detail-closure-incomplete',
  'detail-closure-incomplete',
  'inventory-detail-closure-incomplete',
  'language-programme-closure-incomplete',
  'programme-detail-closure-incomplete',
  'programme-page-closure-incomplete',
  'row-drop-limit-exceeded',
]);
const parseFailure = (code) =>
  /^parse-[a-z][a-z0-9-]{0,89}$/.test(code) ||
  [
    'invalid-calendar-layout',
    'invalid-source-layout',
    'missing-description-layout',
    'missing-detail-layout',
    'transition-page-invalid',
    'transition-state-invalid',
  ].includes(code);
export const rowDropCode =
  /^row-dropped-(?:missing-(?:title|date|event-url)|unresolved-relocation)$/;
export const triageLabels = [
  'baseline-review',
  'storage-or-publication',
  'access-blocked',
  'transient',
  'parser-or-layout',
  'unknown',
];

export const incidentCodePriority = (code) =>
  storage.has(code)
    ? 5
    : access.test(code)
      ? 4
      : rateLimited.test(code)
        ? 3
        : transient.test(code)
          ? 2
          : parser.has(code) || parseFailure(code)
            ? 1
            : 0;

function directClass(codes) {
  if (codes.includes('baseline-review')) return 'baseline-review';
  if (codes.some((code) => storage.has(code))) return 'storage-or-publication';
  if (codes.some((code) => access.test(code))) return 'access-blocked';
  if (codes.some((code) => rateLimited.test(code) || transient.test(code))) return 'transient';
}

export function classifyIncident({ codes, identity, completeGraph }, previous) {
  const direct = directClass(codes);
  if (direct) return direct;
  // An actual parser rejection has response evidence, even when it prevents graph closure.
  if (
    codes.some(
      (code) => parseFailure(code) || rowDropCode.test(code) || code === 'row-drop-limit-exceeded',
    )
  )
    return 'parser-or-layout';
  const repeat = identity && identity === previous?.identity && !directClass(previous.codes);
  return codes.some(
    (code) => parser.has(code) && (completeGraph || (repeat && previous.codes.includes(code))),
  )
    ? 'parser-or-layout'
    : 'unknown';
}

// A capture reference is a lead, not proof the body or full graph is retained.
// Only the authenticated incident summary supplies routing inputs.
export function reportIncidentRoutes(providers, attempt) {
  const shared = new Map();
  for (const { accepted, firstFailure } of providers) {
    const hash = firstFailure?.captureHash;
    if (!accepted && hash) shared.set(hash, (shared.get(hash) ?? 0) + 1);
  }
  return providers
    .filter((p) => !p.accepted)
    .map((p) => {
      const { captureHash, httpStatus, code } = p.firstFailure ?? {};
      const classification = classifyIncident({
        ...p,
        codes: code ? [...p.codes, code] : p.codes,
      });
      // Installed adapters can emit a source-specific layout code before the
      // provider guard. Treat it only as a lead with a successful capture.
      const layoutLead =
        classification === 'parser-or-layout' ||
        code?.endsWith('-layout') ||
        (p.providerId === 'provider:zosch' && code === 'zosch-programme-missing') ||
        (p.providerId === 'provider:slaughterhouse' && code === 'slaughterhouse-category');
      const route =
        attempt !== 1
          ? 'hold-rerun'
          : !['unknown', 'parser-or-layout'].includes(classification)
            ? classification
            : shared.get(captureHash) > 1
              ? 'hold-shared-source'
              : layoutLead &&
                  p.requests === 1 &&
                  captureHash &&
                  httpStatus >= 200 &&
                  httpStatus < 300
                ? 'investigate-isolated'
                : 'request-native-evidence';
      return {
        providerId: p.providerId,
        classification,
        routeAtRun: route,
        requests: p.requests,
        ...(code ? { firstDiagnostic: code } : {}),
        ...(captureHash ? { captureReference: captureHash } : {}),
      };
    });
}
