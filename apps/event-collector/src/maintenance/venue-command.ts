import { lstat, readFile } from 'node:fs/promises';
import { z } from 'zod';
import { createOtlpSession, OtlpSettingsSchema } from '../observability/otlp.js';
import { createMaintenanceStore } from './candidates.js';
import { WorkerRequestSchema, orchestrateVenueWorker } from './venue-worker.js';
import { IsolationConfigSchema } from './isolation.js';
import { replayVenueBundle } from './venue-replay.js';
import {
  reviewVenueInstallation,
  planVenueInstallation,
  applyVenueInstallation,
} from './venue-install.js';
async function json(path: string) {
  const info = await lstat(path);
  if (!info.isFile() || info.size > 8388608) throw Error('Bounded JSON file required');
  return JSON.parse(await readFile(path, 'utf8'));
}
export async function runVenueCommand(
  args: readonly string[],
  io: { stdout: (text: string) => void; stderr: (text: string) => void },
) {
  const controller = new AbortController(),
    interrupt = () => controller.abort();
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', interrupt);
  let session: ReturnType<typeof createOtlpSession> | undefined;
  try {
    const command = args[0],
      flags = new Map<string, string>();
    let paid = false;
    for (let i = 1; i < args.length; i++) {
      const key = args[i]!;
      if (key === '--execute-paid') {
        if (paid) throw Error();
        paid = true;
        continue;
      }
      if (
        ![
          '--store',
          '--request',
          '--ledger-directory',
          '--capture-root',
          '--compiler',
          '--isolation',
          '--key-file',
          '--fake-responses',
          '--fake-sources',
          '--checkout',
          '--telemetry-config',
          '--incident-id',
        ].includes(key) ||
        flags.has(key) ||
        !args[i + 1] ||
        args[i + 1]!.startsWith('--')
      )
        throw Error();
      flags.set(key, args[++i]!);
    }
    const required = (key: string) => {
      const value = flags.get(key);
      if (!value) throw Error('Missing ' + key);
      return value;
    };
    const store = createMaintenanceStore(required('--store')),
      request = await json(required('--request'));
    if (command === 'venue-develop') {
      const checked = WorkerRequestSchema.parse(request);
      let apiKey: string | undefined,
        modelFetcher: typeof fetch | undefined,
        sourceFetcher: typeof fetch | undefined;
      if (checked.mode === 'live-paid') {
        if (!paid || flags.has('--fake-responses') || flags.has('--fake-sources'))
          throw Error('Explicit paid flag required');
        const file = required('--key-file'),
          info = await lstat(file);
        if (
          !info.isFile() ||
          info.uid !== process.getuid?.() ||
          (info.mode & 0o077) !== 0 ||
          info.size > 4096
        )
          throw Error('Private owned key file required');
        apiKey = (await readFile(file, 'utf8')).trim();
        if (!apiKey || /[\r\n]/.test(apiKey)) throw Error();
      } else {
        if (paid || flags.has('--key-file')) throw Error('Synthetic mode forbids credentials');
        const models = z
          .array(z.json())
          .min(1)
          .max(16)
          .parse(await json(required('--fake-responses')));
        let count = 0;
        modelFetcher = async () => {
          const value = models[count++];
          if (!value) throw Error('Synthetic model replies exhausted');
          return Response.json(value);
        };
        const sources = z
          .array(
            z.strictObject({
              url: z.url(),
              status: z.number().int().min(100).max(599),
              body: z.string(),
              contentType: z.string(),
            }),
          )
          .max(128)
          .parse(await json(required('--fake-sources')));
        let sourceCount = 0;
        sourceFetcher = async (input) => {
          const value = sources[sourceCount++],
            url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
          if (!value || value.url !== url) throw Error('Unexpected synthetic source request');
          return new Response(value.body, {
            status: value.status,
            headers: { 'content-type': value.contentType },
          });
        };
      }
      if (flags.has('--telemetry-config'))
        session = createOtlpSession(
          {
            settings: OtlpSettingsSchema.parse(await json(required('--telemetry-config'))),
            diagnostics: [],
          },
          [checked.providerId],
          {},
        );
      const result = await orchestrateVenueWorker({
        store,
        request: checked,
        ledgerDirectory: required('--ledger-directory'),
        captureRoot: required('--capture-root'),
        ...(apiKey ? { apiKey } : {}),
        ...(modelFetcher && sourceFetcher ? { modelFetcher, sourceFetcher } : {}),
        ...(flags.has('--compiler') ? { compilerDirectory: required('--compiler') } : {}),
        ...(flags.has('--isolation')
          ? { isolation: IsolationConfigSchema.parse(await json(required('--isolation'))) }
          : {}),
        signals: session?.telemetry,
        incidentId: flags.get('--incident-id'),
        signal: controller.signal,
      });
      io.stdout(
        JSON.stringify({
          reportHash: result.reportHash,
          status: result.report.status,
          code: result.report.code,
          bundleHash: result.report.bundleHash,
          accounting: result.report.accounting,
          origin: result.report.origin,
          productionEligible: false,
        }) + '\n',
      );
      return result.report.status === 'ready-for-validation'
        ? 0
        : result.report.status === 'accounting-hold'
          ? 3
          : 2;
    }
    if (
      paid ||
      flags.has('--key-file') ||
      flags.has('--fake-responses') ||
      flags.has('--fake-sources') ||
      flags.has('--telemetry-config') ||
      flags.has('--incident-id')
    )
      throw Error('Non-inference operation forbids model credentials/flags');
    if (command === 'venue-replay') {
      const checked = z
        .strictObject({ bundleHash: z.string(), suiteHash: z.string() })
        .parse(request);
      const hash = await replayVenueBundle(store, {
        ...checked,
        compilerDirectory: required('--compiler'),
        isolation: IsolationConfigSchema.parse(await json(required('--isolation'))),
        signal: controller.signal,
      });
      const { VenueReplayReportSchema } = await import('./venue-replay.js');
      const report = await store.load(hash, VenueReplayReportSchema);
      io.stdout(JSON.stringify({ reportHash: hash, outcome: report.outcome }) + '\n');
      return report.outcome === 'passed' ? 0 : 2;
    }
    if (command === 'venue-review') {
      io.stdout(
        JSON.stringify({ promotionHash: await reviewVenueInstallation(store, request) }) + '\n',
      );
      return 0;
    }
    if (command === 'venue-plan') {
      const checked = z
        .strictObject({ promotionHash: z.string(), catalog: z.json() })
        .parse(request);
      io.stdout(
        JSON.stringify({
          planHash: await planVenueInstallation(store, checked.promotionHash, checked.catalog),
        }) + '\n',
      );
      return 0;
    }
    if (command === 'venue-install') {
      const checked = z.strictObject({ planHash: z.string() }).parse(request);
      io.stdout(
        JSON.stringify(
          await applyVenueInstallation(store, checked.planHash, required('--checkout')),
        ) + '\n',
      );
      return 0;
    }
    throw Error('Unknown venue operation');
  } catch {
    io.stderr(
      'Venue worker/installation operation stopped. Inspect bounded local request, retained evidence and task checkout before retrying.\n',
    );
    return 2;
  } finally {
    await session?.shutdown();
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
  }
}
