import { checkOtlpDelivery, type OtlpSession } from '../observability/otlp.js';
import {
  withCliTelemetry,
  renderTelemetryDiagnostics,
  type SignalSubscription,
} from '../observability/cli-lifecycle.js';
import {
  buildApplication,
  buildCommand,
  buildRouteMap,
  run,
  type StricliProcess,
} from '@stricli/core';
import { decimalSourceLimit } from '../sources/runtime-policy.js';
import { collect, CollectRequestSchema, type CollectServices } from '../collector/collect.js';
import { readMaster } from '../storage/recovery.js';
import { writePublicSnapshot } from '../snapshot/write.js';
export interface CliIO {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}
export interface CliDependencies {
  createServices: () => Promise<CollectServices>;
  io: CliIO;
  createTelemetry?: (providerIds: readonly string[]) => OtlpSession;
  signals?: SignalSubscription;
}
/** All option parsing/help is Stricli's; service creation is deferred until a valid command executes. */
export async function runCollectorCli(
  args: readonly string[],
  dependencies: CliDependencies,
): Promise<number> {
  let code = 0;
  const failed = () => {
    code = 1;
    dependencies.io.stderr('Collector input, configuration or storage failed.\n');
  };
  const collecting = buildCommand({
    parameters: {
      flags: {
        venue: {
          kind: 'parsed',
          parse: String,
          variadic: true,
          optional: true,
          brief: 'Repeat a configured venue ID (venue: prefix optional)',
        },
        from: {
          kind: 'parsed',
          parse: String,
          optional: true,
          brief: 'Inclusive Berlin calendar date YYYY-MM-DD',
        },
        to: {
          kind: 'parsed',
          parse: String,
          optional: true,
          brief: 'Inclusive Berlin calendar date YYYY-MM-DD',
        },
        'source-max-requests': {
          kind: 'parsed',
          parse: decimalSourceLimit,
          optional: true,
          brief: 'Shared physical HTTP ceiling, 1–50000 (default 1000)',
        },
        'source-run-timeout-ms': {
          kind: 'parsed',
          parse: decimalSourceLimit,
          optional: true,
          brief: 'Shared source-runtime milliseconds, 1–7200000 (default 300000)',
        },
        'all-published': {
          kind: 'boolean',
          optional: true,
          brief: 'Explicit historical replay/backfill; incompatible with date bounds',
        },
        'dry-run': {
          kind: 'boolean',
          optional: true,
          brief: 'Fetch and plan without master, report, budget or model writes',
        },
        'baseline-provider': {
          kind: 'parsed',
          parse: String,
          optional: true,
          brief: 'Provider ID for early baseline acceptance',
        },
        'baseline-fingerprint': {
          kind: 'parsed',
          parse: String,
          optional: true,
          brief: 'Exact drift fingerprint from baseline review',
        },
        'baseline-evidence': {
          kind: 'parsed',
          parse: String,
          optional: true,
          brief: 'Evidence note explaining why the drift is legitimate (private report)',
        },
      },
    },
    docs: { brief: 'Collect today and future events from enabled providers by default' },
    func: async (flags: {
      venue?: readonly string[];
      from?: string;
      to?: string;
      'all-published'?: boolean;
      'dry-run'?: boolean;
      'source-max-requests'?: number;
      'source-run-timeout-ms'?: number;
      'baseline-provider'?: string;
      'baseline-fingerprint'?: string;
      'baseline-evidence'?: string;
    }) => {
      try {
        const providerId = flags['baseline-provider'],
          fingerprint = flags['baseline-fingerprint'],
          note = flags['baseline-evidence'];
        const request = CollectRequestSchema.parse({
          venueIds: (flags.venue ?? []).map((v) => (v.startsWith('venue:') ? v : `venue:${v}`)),
          ...(flags.from !== undefined ? { from: flags.from } : {}),
          ...(flags.to !== undefined ? { to: flags.to } : {}),
          allPublished: flags['all-published'] ?? false,
          dryRun: flags['dry-run'] ?? false,
          ...(flags['source-max-requests'] !== undefined
            ? { sourceMaxRequests: flags['source-max-requests'] }
            : {}),
          ...(flags['source-run-timeout-ms'] !== undefined
            ? { sourceRunTimeoutMs: flags['source-run-timeout-ms'] }
            : {}),
          ...(providerId !== undefined || fingerprint !== undefined || note !== undefined
            ? { baselineApproval: { providerId, fingerprint, note } }
            : {}),
        });
        const services = await dependencies.createServices();
        await withCliTelemetry(
          {
            services,
            ...(dependencies.createTelemetry ? { create: dependencies.createTelemetry } : {}),
            ...(dependencies.signals ? { signals: dependencies.signals } : {}),
            stderr: dependencies.io.stderr,
          },
          async (services, interrupted) => {
            const result = await collect(request, services);
            code = interrupted() && result.exitCode === 0 ? 2 : result.exitCode;
            const baselineReviews =
              result.collection?.results.flatMap((p) =>
                p.reasons
                  .filter((d) => d.code === 'baseline-review')
                  .map((d) => ({ providerId: p.providerId, fingerprint: d.message })),
              ) ?? [];
            dependencies.io.stdout(
              `${JSON.stringify({ runId: result.runId, sourceRuntime: result.sourceRuntime, ...(result.telemetry ? { telemetry: result.telemetry } : {}), committed: result.committed, commitOutcome: result.commitOutcome, dryRun: result.dryRun, reportPath: result.reportPath, summary: result.summary, diagnostics: result.diagnostics, ...(baselineReviews.length ? { baselineReviews } : {}) })}\n`,
            );
          },
        );
      } catch {
        failed();
      }
    },
  });
  const sources = buildCommand({
    parameters: {},
    docs: { brief: 'List configured providers and known coverage gaps without fetching' },
    func: async () => {
      try {
        const services = await dependencies.createServices();
        dependencies.io.stdout(
          `${JSON.stringify({ providers: services.registry.providers.map((p) => ({ id: p.id, venueId: p.venueId, state: p.state, implemented: Boolean(services.adapters[p.id]) })), venues: services.registry.venues.map((v) => ({ id: v.id, state: v.state })) })}\n`,
        );
      } catch {
        failed();
      }
    },
  });
  const validate = buildCommand({
    parameters: {},
    docs: { brief: 'Validate the authoritative master without changing files' },
    func: async () => {
      try {
        const services = await dependencies.createServices();
        const loaded = await readMaster(services.paths.masterPath);
        if (!loaded.master) throw new Error('Missing master');
        dependencies.io.stdout(`Valid master revision ${loaded.master.revision}.\n`);
      } catch {
        failed();
      }
    },
  });
  const snapshot = buildCommand({
    parameters: {
      flags: {
        output: { kind: 'parsed', parse: String, brief: 'Explicit public snapshot output file' },
      },
    },
    docs: { brief: 'Export the existing public snapshot format without collecting' },
    func: async (flags: { output: string }) => {
      try {
        const services = await dependencies.createServices();
        await writePublicSnapshot({
          masterPath: services.paths.masterPath,
          outputPath: flags.output,
          now: services.clock(),
        });
        dependencies.io.stdout('Public snapshot written.\n');
      } catch {
        failed();
      }
    },
  });
  const telemetryCheck = buildCommand({
    parameters: {},
    docs: {
      brief:
        'Explicit synthetic OTLP transport check; confirm returned trace in backend separately',
    },
    func: async () => {
      let session: OtlpSession | undefined;
      let unsubscribe: () => void = () => {};
      let interrupted = false;
      try {
        try {
          unsubscribe =
            dependencies.signals?.subscribe(() => {
              interrupted = true;
            }) ?? (() => {});
        } catch {
          renderTelemetryDiagnostics(dependencies.io.stderr, [
            'telemetry-signal-subscription-failed',
          ]);
        }
        session = dependencies.createTelemetry?.([]);
        if (!session) {
          dependencies.io.stdout('Telemetry check skipped: not configured.\n');
          code = 2;
          return;
        }
        const result = await checkOtlpDelivery(session);
        dependencies.io.stdout(`${JSON.stringify(result)}\n`);
        code = result.transportAccepted && !interrupted ? 0 : 2;
      } catch {
        code = 2;
        renderTelemetryDiagnostics(dependencies.io.stderr, ['telemetry-delivery-unconfirmed']);
      } finally {
        try {
          if (session) {
            try {
              renderTelemetryDiagnostics(
                dependencies.io.stderr,
                (await session.shutdown()).diagnostics,
              );
            } catch {
              renderTelemetryDiagnostics(dependencies.io.stderr, ['telemetry-shutdown-failed']);
            }
          }
        } finally {
          try {
            unsubscribe();
          } catch {
            renderTelemetryDiagnostics(dependencies.io.stderr, [
              'telemetry-signal-unsubscribe-failed',
            ]);
          }
        }
      }
    },
  });
  const app = buildApplication(
    buildRouteMap({
      routes: {
        collect: collecting,
        sources,
        validate,
        snapshot,
        'telemetry-check': telemetryCheck,
      },
      defaultCommand: 'collect',
      docs: { brief: 'Raus in Berlin event collector' },
    }),
    { name: 'collector' },
  );
  // Stricli sets exitCode with ??=; initializing it to zero hides parser failures.
  const localProcess: StricliProcess = {
    stdout: { write: dependencies.io.stdout },
    stderr: { write: () => {} },
    env: { STRICLI_SKIP_VERSION_CHECK: '1', STRICLI_NO_COLOR: '1' },
  };
  await run(app, args, { process: localProcess });
  if (localProcess.exitCode && !code) {
    dependencies.io.stderr('Invalid collector command/options. Use --help.\n');
    return 1;
  }
  return code;
}
