import type { OtlpSession } from './otlp.js';
import type { CollectServices } from '../collector/collect.js';
export interface SignalSubscription {
  subscribe(handler: (signal: 'SIGINT' | 'SIGTERM') => void): () => void;
}
/** Only fixed policy codes may reach CLI diagnostics; an exporter error object is never rendered. */
export function renderTelemetryDiagnostics(
  write: (text: string) => void,
  codes: readonly string[],
) {
  const safe = [...new Set(codes.filter((code) => /^telemetry-[a-z-]+$/.test(code)))];
  if (safe.length)
    try {
      write(
        `Telemetry delivery/configuration: ${safe.join(', ')}. Local collection outcome is unchanged.\n`,
      );
    } catch {
      /* diagnostic output cannot skip local work */
    }
}
export async function withCliTelemetry<T>(
  options: {
    services: CollectServices;
    create?: (providerIds: readonly string[]) => OtlpSession;
    signals?: SignalSubscription;
    stderr: (text: string) => void;
  },
  action: (services: CollectServices, interrupted: () => boolean) => Promise<T>,
): Promise<T> {
  const abort = new AbortController();
  let interrupted = false;
  let unsubscribe: () => void = () => {};
  let session: OtlpSession | undefined;
  try {
    try {
      session = options.create?.(options.services.registry.providers.map((p) => p.id));
    } catch {
      renderTelemetryDiagnostics(options.stderr, ['telemetry-configuration-invalid']);
    }
    if (session) renderTelemetryDiagnostics(options.stderr, session.diagnostics);
    try {
      unsubscribe =
        options.signals?.subscribe(() => {
          interrupted = true;
          abort.abort();
        }) ?? (() => {});
    } catch {
      renderTelemetryDiagnostics(options.stderr, ['telemetry-signal-subscription-failed']);
    }
    const signal = options.services.signal
      ? AbortSignal.any([options.services.signal, abort.signal])
      : abort.signal;
    return await action(
      {
        ...options.services,
        signal,
        ...(session?.configured ? { telemetry: session.telemetry } : {}),
      },
      () => interrupted,
    );
  } finally {
    try {
      if (session) {
        const owned = session;
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          const result = await Promise.race([
            owned.shutdown(),
            new Promise<never>((_, reject) => {
              timer = setTimeout(
                () => reject(new Error('Shutdown timeout')),
                Math.min(10000, Math.max(100, owned.shutdownTimeoutMs)) + 50,
              );
            }),
          ]);
          renderTelemetryDiagnostics(options.stderr, result.diagnostics);
        } catch {
          renderTelemetryDiagnostics(options.stderr, ['telemetry-shutdown-failed']);
        } finally {
          if (timer) clearTimeout(timer);
        }
      }
    } finally {
      try {
        unsubscribe();
      } catch {
        renderTelemetryDiagnostics(options.stderr, ['telemetry-signal-unsubscribe-failed']);
      }
    }
  }
}
