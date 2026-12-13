import {
  isRedirectStatus,
  SourceError,
  SourceTransport,
  type SourceBudget,
  type SourceOptions,
} from '../sources/transport.js';

export type LegacyRouteFixture = Required<Pick<SourceOptions, 'fetch'>> &
  Pick<SourceOptions, 'now' | 'sleep' | 'recordedCaptureTime'>;

/** Use native retries and receipts, refusing an off-route Location before it spends an attempt. */
export function createLegacyRouteTransport(
  runId: string,
  fixture: LegacyRouteFixture,
  allowedHosts: readonly string[],
) {
  // The broker awaits each GET before granting the next turn.
  let active: ((url: URL) => boolean) | undefined;
  const transport = new SourceTransport({
    ...fixture,
    runId,
    allowedHosts,
    async fetch(input, init) {
      const allows = active;
      const url = new URL(String(input));
      if (!allows?.(url)) throw new SourceError('policy', 'Request outside source routes');
      const response = await fixture.fetch(input, init);
      const location = isRedirectStatus(response.status) && response.headers.get('location');
      const next = location && URL.parse(location, url.href);
      if (next && !allows(next)) {
        void response.body?.cancel().catch(() => {});
        throw new SourceError('policy', 'Redirect outside source routes');
      }
      return response;
    },
  });
  return {
    async get(
      target: URL,
      signal: AbortSignal,
      budget: SourceBudget,
      allows: (url: URL) => boolean,
    ) {
      active = allows;
      try {
        return await transport.get(target.href, signal, budget);
      } finally {
        active = undefined;
      }
    },
  };
}
