import type { SourceRepresentation, SourceTransport } from './transport.js';

export interface SourceTransportBinding {
  signal?: AbortSignal | undefined;
  /** The provider selects its representation; absence preserves transport negotiation. */
  representation?: SourceRepresentation | ((url: string) => SourceRepresentation | undefined);
}

/** Bind run cancellation without replacing the crawl's mutable budget or transport receiver. */
export function bindSourceTransport(
  transport: Pick<SourceTransport, 'get'>,
  options: SourceTransportBinding = {},
): Pick<SourceTransport, 'get'> {
  return {
    get(url, signal, budget) {
      const combined = options.signal
        ? AbortSignal.any([options.signal, ...(signal ? [signal] : [])])
        : signal;
      const representation =
        typeof options.representation === 'function'
          ? options.representation(url)
          : options.representation;
      return transport.get(url, combined, budget, representation);
    },
  };
}
