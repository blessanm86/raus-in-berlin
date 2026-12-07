import { afterEach, expect, it, vi } from 'vitest';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
vi.mock('@opentelemetry/exporter-logs-otlp-http', async (importOriginal) => {
  const original = await importOriginal<typeof import('@opentelemetry/exporter-logs-otlp-http')>();
  return {
    ...original,
    OTLPLogExporter: class extends original.OTLPLogExporter {
      constructor() {
        super();
        throw new Error('private constructor diagnostic');
      }
    },
  };
});
import { createOtlpSession, OtlpSettingsSchema } from '../src/observability/otlp.js';
afterEach(() => vi.restoreAllMocks());
it('cleans a previously constructed official exporter when a later signal constructor fails', async () => {
  const shutdown = vi.spyOn(OTLPTraceExporter.prototype, 'shutdown');
  const session = createOtlpSession(
    {
      settings: OtlpSettingsSchema.parse({
        enabled: true,
        endpoint: 'https://ingress.example.invalid',
        headers: {},
      }),
      diagnostics: [],
    },
    [],
    {},
  );
  expect(session.configured).toBe(false);
  expect(session.diagnostics).toEqual(['telemetry-configuration-invalid']);
  expect(shutdown).toHaveBeenCalledOnce();
  expect(JSON.stringify(session.diagnostics)).not.toContain('private');
  await session.shutdown();
});
