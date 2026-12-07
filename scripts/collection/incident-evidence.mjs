const code = /^[a-z][a-z0-9-]{0,95}$/;
const sourceId = /^source:[a-z0-9][a-z0-9._-]{0,118}$/i;
const hash = /^[a-f0-9]{64}$/;
const matches = (value, pattern) => typeof value === 'string' && pattern.test(value);

// Issue text must not contain raw diagnostic messages, credentials or query values.
export function incidentRequestUrl(input) {
  const url = URL.parse(input ?? '');
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) return;
  const path = url.origin + url.pathname;
  if (path.length <= 1024 && !/[`\s<>]/.test(path)) return path;
}

export function firstIncidentFailure(provider, failedRequests) {
  if (provider.reasons.some((reason) => reason.code === 'baseline-review'))
    return { code: 'baseline-review' };
  const source = provider.sources.find((source) =>
    ['partial', 'failed', 'blocked'].includes(source.status),
  );
  const diagnostic = source?.diagnostics[0] ?? provider.reasons[0];
  const evidence = diagnostic?.evidence?.find(
    (ref) => ref.sourceId === source?.sourceId && ref.runId === source?.runId,
  );
  const transport = failedRequests?.get(source?.sourceId);
  const request = evidence ?? transport;
  const url = incidentRequestUrl(request?.url);
  const status =
    transport?.captureHash === request?.captureHash ? transport?.httpStatus : undefined;
  return {
    ...(matches(diagnostic?.code, code) ? { code: diagnostic.code } : {}),
    ...(matches(source?.sourceId, sourceId) ? { sourceId: source.sourceId } : {}),
    ...(source ? { sourceStatus: source.status } : {}),
    ...(url ? { url } : {}),
    ...(httpStatus(status) ? { httpStatus: status } : {}),
    ...(matches(request?.captureHash, hash) ? { captureHash: request.captureHash } : {}),
  };
}

const httpStatus = (status) => Number.isInteger(status) && status >= 100 && status <= 599;

export function validIncidentFailure(failure) {
  return (
    failure !== null &&
    typeof failure === 'object' &&
    !Array.isArray(failure) &&
    (failure.code === undefined || matches(failure.code, code)) &&
    (failure.sourceId === undefined || matches(failure.sourceId, sourceId)) &&
    (failure.sourceStatus === undefined ||
      ['partial', 'failed', 'blocked'].includes(failure.sourceStatus)) &&
    (failure.url === undefined ||
      (typeof failure.url === 'string' && incidentRequestUrl(failure.url) === failure.url)) &&
    (failure.httpStatus === undefined || httpStatus(failure.httpStatus)) &&
    (failure.captureHash === undefined || matches(failure.captureHash, hash))
  );
}
