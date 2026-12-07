import { runVenueCommand } from './venue-command.js';
import { lstat, readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { createMaintenanceStore } from './candidates.js';
import {
  GenerationRequestSchema,
  investigateFailure,
  orchestrateGeneration,
} from './orchestrate.js';
import { IsolationConfigSchema } from './isolation.js';
import { createOtlpSession, OtlpSettingsSchema } from '../observability/otlp.js';
const help =
  'Usage: maintenance investigate --store PATH --request FILE | generate --store PATH --request FILE --ledger-directory PATH --isolation FILE --compiler PATH [--fake-responses FILE | --execute-paid --key-file FILE] [--telemetry-config FILE] [--incident-id NUMBER]\nVenue bridge: venue-develop | venue-replay | venue-review | venue-plan | venue-install; see docs/event-collector/venue-worker.md.\n';
async function json(path: string) {
  const info = await lstat(path);
  if (!info.isFile() || info.size > 1048576) throw new Error('Invalid input file');
  return JSON.parse(await readFile(path, 'utf8')) as unknown;
}
export async function runMaintenanceCommand(
  args: readonly string[],
  io: { stdout: (value: string) => void; stderr: (value: string) => void },
) {
  if (args[0] === 'venue-install') {
    try {
      const flags = new Map<string, string>();
      for (let i = 1; i < args.length; i += 2) {
        const key = args[i]!,
          value = args[i + 1];
        if (
          !['--store', '--request', '--checkout'].includes(key) ||
          flags.has(key) ||
          !value ||
          value.startsWith('--')
        )
          throw Error('Expected store, request and checkout');
        flags.set(key, value);
      }
      if (flags.size !== 3) throw Error('Expected store, request and checkout');
      const { planHash } = z
        .strictObject({ planHash: z.string().regex(/^[a-f0-9]{64}$/) })
        .parse(await json(flags.get('--request')!));
      const { installGeneratedVenue } = await import(
        new URL('../../../../scripts/collection/install-generated-venue.mjs', import.meta.url).href
      );
      io.stdout(
        JSON.stringify(
          await installGeneratedVenue(flags.get('--store'), planHash, flags.get('--checkout')),
        ) + '\n',
      );
      return 0;
    } catch {
      io.stderr(
        'Venue installation stopped. Inspect the bounded request, reviewed plan and task checkout.\n',
      );
      return 2;
    }
  }
  if (args[0]?.startsWith('venue-')) return runVenueCommand(args, io);
  if (args.length === 0 || args[0] === '--help') {
    io.stdout(help);
    return args[0] === '--help' ? 0 : 2;
  }
  let session: ReturnType<typeof createOtlpSession> | undefined;
  try {
    const command = args[0],
      flags = new Map<string, string>();
    let paid = false;
    for (let i = 1; i < args.length; i++) {
      const key = args[i]!;
      if (key === '--execute-paid') {
        if (paid) throw new Error();
        paid = true;
        continue;
      }
      if (
        ![
          '--store',
          '--request',
          '--ledger-directory',
          '--isolation',
          '--compiler',
          '--key-file',
          '--fake-responses',
          '--telemetry-config',
          '--incident-id',
        ].includes(key) ||
        flags.has(key) ||
        !args[i + 1] ||
        args[i + 1]!.startsWith('--')
      )
        throw new Error();
      flags.set(key, args[++i]!);
    }
    const required = (name: string) => {
        const value = flags.get(name);
        if (!value) throw new Error();
        return value;
      },
      store = createMaintenanceStore(required('--store')),
      input = await json(required('--request'));
    if (command === 'investigate') {
      if (paid || [...flags.keys()].some((key) => !['--store', '--request'].includes(key)))
        throw new Error();
      io.stdout(JSON.stringify(await investigateFailure(store, input)) + '\n');
      return 0;
    }
    if (command !== 'generate') throw new Error();
    const request = GenerationRequestSchema.parse(input);
    let apiKey: string, fetcher: import('@openrouter/sdk/lib/http.js').Fetcher | undefined;
    if (request.mode === 'live-paid') {
      if (!paid || flags.has('--fake-responses')) throw new Error();
      const keyFile = required('--key-file'),
        info = await lstat(keyFile);
      if (
        !info.isFile() ||
        info.uid !== process.getuid?.() ||
        (info.mode & 0o077) !== 0 ||
        info.size > 4096
      )
        throw new Error();
      apiKey = (await readFile(keyFile, 'utf8')).trim();
      if (!apiKey || /[\r\n]/.test(apiKey)) throw new Error();
    } else {
      if (paid || flags.has('--key-file')) throw new Error();
      apiKey = 'offline-simulation-no-credential';
      const replies = z
        .array(
          z.strictObject({
            status: z.number().int().min(200).max(599),
            body: z.json(),
            retryAfter: z.string().max(128).optional(),
          }),
        )
        .min(1)
        .max(3)
        .parse(await json(required('--fake-responses')));
      let count = 0;
      fetcher = async () => {
        const response = replies[count++];
        if (!response) throw new Error('Simulation replies exhausted');
        return Response.json(response.body, {
          status: response.status,
          ...(response.retryAfter ? { headers: { 'retry-after': response.retryAfter } } : {}),
        });
      };
    }
    if (flags.has('--telemetry-config'))
      session = createOtlpSession(
        {
          settings: OtlpSettingsSchema.parse(await json(flags.get('--telemetry-config')!)),
          diagnostics: [],
        },
        [request.providerId],
        {},
      );
    const abort = new AbortController(),
      interrupt = () => abort.abort();
    process.once('SIGINT', interrupt);
    process.once('SIGTERM', interrupt);
    try {
      const result = await orchestrateGeneration({
        store,
        request,
        apiKey,
        ledgerDirectory: required('--ledger-directory'),
        compilerDirectory: required('--compiler'),
        isolation: IsolationConfigSchema.parse(await json(required('--isolation'))),
        ...(fetcher ? { fetcher } : {}),
        ...(session ? { signals: session.telemetry } : {}),
        incidentId: flags.get('--incident-id'),
        signal: abort.signal,
      });
      io.stdout(
        JSON.stringify({
          reportHash: result.reportHash,
          runId: result.report.runId,
          status: result.report.status,
          code: result.report.code,
          automaticPromotion: false,
        }) + '\n',
      );
      return result.report.status === 'ready-for-review' || result.report.status === 'triaged'
        ? 0
        : result.report.status === 'cancelled'
          ? 130
          : result.report.status === 'accounting-hold'
            ? 3
            : 2;
    } finally {
      process.off('SIGINT', interrupt);
      process.off('SIGTERM', interrupt);
    }
  } catch {
    io.stderr(
      'Maintenance request/configuration failed; no automatic promotion. Inspect explicit request and local evidence.\n',
    );
    return 2;
  } finally {
    await session?.shutdown();
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  process.exitCode = await runMaintenanceCommand(process.argv.slice(2), {
    stdout: (value) => {
      process.stdout.write(value);
    },
    stderr: (value) => {
      process.stderr.write(value);
    },
  });
