import { z } from 'zod';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { OTLPLogExporter } from '@opentelemetry/exporter-logs-otlp-http';
import { OTLPMetricExporter } from '@opentelemetry/exporter-metrics-otlp-http';
import { CompressionAlgorithm } from '@opentelemetry/otlp-exporter-base';
import {
  createCollectorTelemetry,
  type CollectorTelemetry,
  type TelemetryOptions,
} from './telemetry.js';
import { inStage, emitSignal } from './signals.js';
import { MeterProvider, AggregationTemporality } from '@opentelemetry/sdk-metrics';
import { setTimeout as delay } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
const headerNames = ['authorization', 'dash0-dataset'] as const;
const signals = ['TRACES', 'LOGS', 'METRICS'] as const;
const prefixes = ['OTEL_EXPORTER_OTLP', ...signals.map((s) => `OTEL_EXPORTER_OTLP_${s}`)];
const safeEndpoint = z
  .string()
  .max(2048)
  .transform((value, ctx) => {
    try {
      const url = new URL(value);
      if (
        url.username ||
        url.password ||
        url.search ||
        url.hash ||
        !(
          url.protocol === 'https:' ||
          (url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))
        )
      )
        throw new Error('unsafe endpoint');
      return url.href.replace(/\/$/, '');
    } catch {
      ctx.addIssue({ code: 'custom', message: 'Invalid telemetry endpoint' });
      return z.NEVER;
    }
  });
const headerValue = z
  .string()
  .min(1)
  .max(4096)
  .refine(
    (value) => !/[\x00-\x20\x7f]/.test(value.replace(/^Bearer /, '')),
    'Invalid telemetry header',
  );
export const OtlpSettingsSchema = z
  .strictObject({
    enabled: z.literal(true),
    endpoint: safeEndpoint,
    headers: z.strictObject({
      authorization: headerValue.regex(/^Bearer [A-Za-z0-9._~+/=-]+$/).optional(),
      'dash0-dataset': z
        .string()
        .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/)
        .optional(),
    }),
    requestTimeoutMs: z.number().int().min(10).max(2000).default(300),
    shutdownTimeoutMs: z.number().int().min(100).max(10000).default(2000),
  })
  .refine(
    (s) => s.shutdownTimeoutMs >= 4 * s.requestTimeoutMs + 100,
    'Shutdown budget must cover native retry/socket drain',
  );
export type OtlpSettings = z.infer<typeof OtlpSettingsSchema>;
export type TelemetrySettings = { enabled: false } | OtlpSettings;
export interface TelemetryConfiguration {
  settings: TelemetrySettings;
  diagnostics: string[];
}
/** Strict OTLP key=value parsing, with case normalization and percent decoding before allowlisting. */
export function parseOtlpHeaders(raw: string): Record<string, string> {
  const headers: Record<string, string> = {};
  if (!raw.trim()) return headers;
  for (const pair of raw.split(',')) {
    const split = pair.indexOf('=');
    if (split < 1) throw new Error('Invalid telemetry headers');
    const rawName = pair.slice(0, split).trim();
    if (!/^[A-Za-z0-9-]+$/.test(rawName)) throw new Error('Unsupported encoded header name');
    const name = rawName.toLowerCase();
    const value = decodeURIComponent(pair.slice(split + 1).trim());
    if (!headerNames.some((h) => h === name) || Object.hasOwn(headers, name))
      throw new Error('Unsupported telemetry headers');
    headers[name] = value;
  }
  OtlpSettingsSchema.shape.headers.parse(headers);
  return headers;
}
/** Opt-in named variables only; no .env, Dash0 profile, account or filesystem credential discovery. */
export function telemetryFromEnvironment(
  environment: Readonly<Record<string, string | undefined>>,
): TelemetryConfiguration {
  if (
    environment.WGB_TELEMETRY_ENABLED === undefined ||
    environment.WGB_TELEMETRY_ENABLED === 'false'
  )
    return { settings: { enabled: false }, diagnostics: [] };
  try {
    if (environment.WGB_TELEMETRY_ENABLED !== 'true') throw new Error('Invalid opt-in');
    const settings = OtlpSettingsSchema.parse({
      enabled: true,
      endpoint: environment.OTEL_EXPORTER_OTLP_ENDPOINT,
      headers: parseOtlpHeaders(environment.OTEL_EXPORTER_OTLP_HEADERS ?? ''),
      ...(environment.OTEL_EXPORTER_OTLP_TIMEOUT
        ? { requestTimeoutMs: Number(environment.OTEL_EXPORTER_OTLP_TIMEOUT) }
        : {}),
      ...(environment.WGB_TELEMETRY_SHUTDOWN_TIMEOUT_MS
        ? { shutdownTimeoutMs: Number(environment.WGB_TELEMETRY_SHUTDOWN_TIMEOUT_MS) }
        : {}),
    });
    return { settings, diagnostics: [] };
  } catch {
    return { settings: { enabled: false }, diagnostics: ['telemetry-configuration-invalid'] };
  }
}
/** The genuine exporter merges ambient inputs eagerly. Refuse extras/conflicts/TLS files before constructing it. */
export function validateAmbientOtlp(
  settings: OtlpSettings,
  environment: Readonly<Record<string, string | undefined>>,
) {
  for (const prefix of prefixes) {
    for (const suffix of ['CERTIFICATE', 'CLIENT_CERTIFICATE', 'CLIENT_KEY'])
      if (environment[`${prefix}_${suffix}`])
        throw new Error('Ambient telemetry file configuration unsupported');
    const raw = environment[`${prefix}_HEADERS`];
    if (raw) {
      const headers = parseOtlpHeaders(raw);
      for (const [key, value] of Object.entries(headers))
        if (settings.headers[key as keyof typeof settings.headers] !== value)
          throw new Error('Ambient telemetry header conflict');
    }
    const endpoint = environment[`${prefix}_ENDPOINT`];
    if (endpoint) {
      const suffix =
        prefix === 'OTEL_EXPORTER_OTLP' ? '' : `/v1/${prefix.split('_').at(-1)!.toLowerCase()}`;
      if (safeEndpoint.parse(endpoint) !== `${settings.endpoint}${suffix}`)
        throw new Error('Ambient endpoint conflict');
    }
    const timeout = environment[`${prefix}_TIMEOUT`];
    if (timeout && Number(timeout) !== settings.requestTimeoutMs)
      throw new Error('Ambient timeout conflict');
    const compression = environment[`${prefix}_COMPRESSION`];
    if (compression && compression !== 'none') throw new Error('Ambient compression unsupported');
  }
}
export interface OtlpSession {
  telemetry: CollectorTelemetry;
  configured: boolean;
  diagnostics: string[];
  acknowledgedSignals(): string[];
  shutdownTimeoutMs: number;
  shutdown(): ReturnType<CollectorTelemetry['shutdown']>;
}
/** Real official HTTP/JSON exporters; fixed options prevent SDK defaults from selecting a destination or credentials. */
export function createOtlpSession(
  configuration: TelemetryConfiguration,
  providerIds: readonly string[] = [],
  environment: Readonly<Record<string, string | undefined>> = process.env,
  productionCi?: TelemetryOptions['productionCi'],
): OtlpSession {
  let settings: OtlpSettings;
  const diagnostics = [...configuration.diagnostics];
  try {
    if (!configuration.settings.enabled) return off();
    settings = OtlpSettingsSchema.parse(configuration.settings);
    validateAmbientOtlp(settings, environment);
    // Validate actual SDK-consumed process values too when a caller supplied a separate configuration/environment snapshot.
    if (environment !== process.env) validateAmbientOtlp(settings, process.env);
  } catch {
    diagnostics.push('telemetry-configuration-invalid');
    return off();
  }
  const acknowledged = new Set<string>();
  let active = true;
  const constructed: { shutdown(): Promise<void> }[] = [];
  let lastExportStarted: number | null = null;
  const agents: import('node:http').Agent[] = [];
  const drainMs = 2 * settings.requestTimeoutMs + 50;
  const headers: Record<string, string> = {};
  for (const name of headerNames) {
    const value = settings.headers[name];
    if (value !== undefined) headers[name] = value;
  }
  const selfMetrics = new MeterProvider({ readers: [] });
  const common = {
    headers,
    selfObsMeterProvider: selfMetrics,
    timeoutMillis: settings.requestTimeoutMs,
    concurrencyLimit: 1,
    compression: CompressionAlgorithm.NONE,
    keepAlive: false,
    httpAgentOptions: async (protocol: string) => {
      const { Agent } = await (protocol === 'http:' ? import('node:http') : import('node:https'));
      const agent = new Agent({ keepAlive: false, maxSockets: 1 });
      agents.push(agent);
      return agent;
    },
    userAgent: 'raus-in-berlin-collector/1',
  };
  try {
    const traceExporter = new OTLPTraceExporter({
      ...common,
      url: `${settings.endpoint}/v1/traces`,
    });
    constructed.push(traceExporter);
    const logExporter = new OTLPLogExporter({ ...common, url: `${settings.endpoint}/v1/logs` });
    constructed.push(logExporter);
    const metricExporter = new OTLPMetricExporter({
      ...common,
      temporalityPreference: AggregationTemporality.CUMULATIVE,
      url: `${settings.endpoint}/v1/metrics`,
    });
    constructed.push(metricExporter);
    // Observe callback acknowledgments without replacing the official exporter or serializer.
    const originalTrace = traceExporter.export.bind(traceExporter);
    traceExporter.export = (data, callback) => {
      lastExportStarted = performance.now();
      return originalTrace(data, (result) => {
        if (active && result.code === 0) acknowledged.add('traces');
        callback(result);
      });
    };
    const originalLog = logExporter.export.bind(logExporter);
    logExporter.export = (data, callback) => {
      lastExportStarted = performance.now();
      return originalLog(data, (result) => {
        if (active && result.code === 0) acknowledged.add('logs');
        callback(result);
      });
    };
    const originalMetric = metricExporter.export.bind(metricExporter);
    metricExporter.export = (data, callback) => {
      lastExportStarted = performance.now();
      return originalMetric(data, (result) => {
        if (active && result.code === 0) acknowledged.add('metrics');
        callback(result);
      });
    };
    const telemetry = createCollectorTelemetry({
      enabled: true,
      providerIds,
      ...(productionCi ? { productionCi } : {}),
      spanExporter: traceExporter,
      logExporter,
      metricExporter,
      exportTimeoutMs: settings.requestTimeoutMs + 100,
      shutdownTimeoutMs: settings.shutdownTimeoutMs - drainMs,
      drainExports: {
        timeoutMs: drainMs,
        wait: async () => {
          const closing = Promise.allSettled(constructed.map((exporter) => exporter.shutdown()));
          const remaining =
            lastExportStarted === null ? 0 : lastExportStarted + drainMs - performance.now();
          if (remaining > 0) await delay(remaining);
          active = false;
          for (const agent of agents) agent.destroy();
          await selfMetrics.shutdown();
          if ((await closing).some((result) => result.status === 'rejected'))
            throw new Error('OTLP exporter shutdown failed');
        },
      },
    });
    return {
      telemetry,
      configured: true,
      diagnostics,
      shutdownTimeoutMs: settings.shutdownTimeoutMs,
      acknowledgedSignals: () => [...acknowledged].sort(),
      shutdown: () => telemetry.shutdown(),
    };
  } catch {
    active = false;
    for (const exporter of constructed) {
      try {
        void exporter.shutdown().catch(() => {});
      } catch {
        /* no export started during construction */
      }
    }
    for (const agent of agents) agent.destroy();
    void selfMetrics.shutdown().catch(() => {});
    diagnostics.push('telemetry-configuration-invalid');
    return off();
  }
  function off(): OtlpSession {
    const telemetry = createCollectorTelemetry();
    return {
      telemetry,
      configured: false,
      shutdownTimeoutMs: 1000,
      diagnostics: [...new Set(diagnostics)],
      acknowledgedSignals: () => [],
      shutdown: () => telemetry.shutdown(),
    };
  }
}
export async function checkOtlpDelivery(session: OtlpSession) {
  if (!session.configured)
    return {
      configured: false,
      transportAccepted: false,
      backendVisibility: 'not-verified' as const,
      runId: null,
      telemetry: null,
      diagnostics: session.diagnostics,
    };
  const runId = `run:telemetry-check-${randomUUID()}`;
  const correlation = await inStage(session.telemetry, { stage: 'run', runId }, () => {
    const correlation = session.telemetry.correlation();
    emitSignal(
      session.telemetry,
      { stage: 'validation', runId },
      { outcome: 'success' },
      { accepted: 1 },
    );
    return correlation;
  });
  const result = await session.shutdown();
  const transportAccepted =
    result.ok &&
    ['traces', 'logs', 'metrics'].every((s) => session.acknowledgedSignals().includes(s));
  return {
    configured: true,
    transportAccepted,
    backendVisibility: 'not-verified' as const,
    runId,
    telemetry: correlation,
    diagnostics: [
      ...session.diagnostics,
      ...result.diagnostics,
      ...(!transportAccepted ? ['telemetry-delivery-unconfirmed'] : []),
    ],
  };
}
