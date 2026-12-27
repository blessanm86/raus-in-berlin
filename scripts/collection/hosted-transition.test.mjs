import assert from 'node:assert/strict';
import childProcess, { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  now,
  scenarios,
  scenarioInput,
  syntheticBundle,
  syntheticTransition,
} from '../../apps/event-collector/acceptance/fixtures/venue-machine.mjs';
import { defaultRegistry, defaultServices } from '../../apps/event-collector/dist/cli/config.js';
import { collect } from '../../apps/event-collector/dist/collector/collect.js';
import catalog from '../../apps/event-collector/dist/generated-venues/catalog.json' with { type: 'json' };
import { generatedProviders } from '../../apps/event-collector/dist/generated-venues/index.js';
import {
  GeneratedTransitionIsolationError,
  HOSTED_TRANSITION_IMAGE,
  hostedTransitionUnavailable,
  withHostedTransition,
} from '../../apps/event-collector/dist/maintenance/hosted-transition.js';
import pins from '../../apps/event-collector/dist/maintenance/hosted-transition-pins.json' with { type: 'json' };
import { canonical, digest } from '../../apps/event-collector/dist/maintenance/venue-data.js';
import { installationFiles } from '../../apps/event-collector/dist/maintenance/venue-install.js';
import {
  createGeneratedAdapter,
  createVenueAdapter,
  generatedVenueRegistry,
} from '../../apps/event-collector/dist/maintenance/venue-runtime.js';
import { exportPublicSnapshot } from '../../apps/event-collector/dist/snapshot/export.js';
import { SourceTransport } from '../../apps/event-collector/dist/sources/transport.js';
import { ProviderRegistrySchema } from '../../packages/events/dist/index.js';
import { validateMaster } from '../checkpoints/master.mjs';
import { saveObjectCheckpoint, TransferBudget } from '../checkpoints/objects.mjs';
import {
  publishSnapshot,
  readSnapshotPublication,
  readPublicationPointer,
} from './snapshot-publication.mjs';
import { runCollection } from './run.mjs';

const docker = (...args) =>
  execFileSync('/usr/bin/docker', ['--host', 'unix:///var/run/docker.sock', ...args], {
    encoding: 'utf8',
  }).trim();
const containers = () =>
  docker('ps', '-aq', '--filter', 'name=^/ble-transition-').split('\n').filter(Boolean).sort();
const deadline = () => AbortSignal.timeout(20_000);

test('all admitted active installations match the actual CI host and prepared isolate', async () => {
  const services = await defaultServices();
  assert.deepEqual(services.providerRuntimeFailures, {});
  for (const row of catalog.filter((row) => row.active))
    assert.equal(services.adapters[row.providerId]?.definition.id, row.providerId);
});

test('offline Columbia selection preserves scheduled registry without loading the host adapter', () => {
  const config = new URL('../../apps/event-collector/dist/cli/config.js', import.meta.url);
  execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '--eval',
      `
        import assert from 'node:assert/strict';
        import { registerHooks } from 'node:module';
        const hooks = registerHooks({ load(url, context, nextLoad) {
          if (url.includes('/venues/columbia-theater/'))
            assert.ok(url.endsWith('/definition.js'), 'Columbia executable loaded on the host');
          return nextLoad(url, context);
        } });
        const { defaultServices } = await import(${JSON.stringify(config.href)});
        const offline = await defaultServices({
          bundle: new Uint8Array(), paths: {},
          createRuntime: () => assert.fail('Service construction must not create a source runtime'),
        });
        hooks.deregister();
        const normal = await defaultServices();
        assert.deepEqual(offline.registry, normal.registry);
        assert.deepEqual(Object.keys(offline.adapters).sort(), Object.keys(normal.adapters).sort());
        for (const [id, adapter] of Object.entries(normal.adapters)) {
          if (id === 'provider:columbia-theater') {
            assert.deepEqual(offline.adapters[id].definition, adapter.definition);
            assert.notEqual(offline.adapters[id], adapter);
          } else assert.equal(offline.adapters[id], adapter);
        }
      `,
    ],
    { timeout: 15_000, stdio: 'pipe' },
  );
});

test('isolated worker cannot see synthetic credentials, read/write files, connect, or spawn', async (t) => {
  assert.equal(
    await hostedTransitionUnavailable(),
    null,
    'the exact pinned image is locally usable before a transition starts',
  );
  const root = await mkdtemp(join(tmpdir(), 'ble-isolation-qualification-'));
  const sentinelFile = join(root, 'host-only');
  await writeFile(sentinelFile, 'synthetic-fs-sentinel');
  process.env.PRIVATE_STORAGE_R2 = 'synthetic-r2-sentinel';
  t.after(async () => {
    delete process.env.PRIVATE_STORAGE_R2;
    await rm(root, { recursive: true, force: true });
  });
  const before = containers();
  // This deliberately bypasses the format gate with a trusted test probe. It
  // checks the effective permissions, not whether Acorn rejects these imports.
  const code = `
    import {readFileSync, writeFileSync} from 'node:fs';
    import {spawnSync} from 'node:child_process';
    import {connect} from 'node:net';
    import {networkInterfaces} from 'node:os';
    const denied=fn=>{try { fn(); return false; } catch (e) { return e.code === 'ERR_ACCESS_DENIED'; }};
    export async function transition({sentinelFile}, helpers) {
      const netDenied = await new Promise(resolve => {
        try { connect({host:'127.0.0.1',port:9}).on('error', e => resolve(e.code === 'ERR_ACCESS_DENIED')).on('connect', () => resolve(false)); }
        catch (e) { resolve(e.code === 'ERR_ACCESS_DENIED'); }
      });
      return { credentialAbsent: !Object.hasOwn(process.env, 'PRIVATE_STORAGE_R2'),
        sandboxReadDenied: denied(() => readFileSync('/input/worker.mjs')),
        hostReadDenied: denied(() => readFileSync(sentinelFile)),
        writeDenied: denied(() => writeFileSync('/tmp/probe', 'synthetic')),
        childDenied: denied(() => spawnSync('/bin/true')),
        noExternalInterface: Object.values(networkInterfaces()).flat().every(entry => entry.internal), netDenied,
        html: helpers.decodeEntities('A&amp;B'), time: helpers.resolveBerlinCivilTime('2026-10-25','02:30').resolution,
        uid: process.getuid(), node: process.versions.node };
    }`;
  const value = await withHostedTransition(code, deadline(), async (transition) => {
    const [id] = containers().filter((id) => !before.includes(id));
    assert.ok(id, 'an actual sandbox container must exist');
    const [{ HostConfig, Mounts }] = JSON.parse(docker('inspect', id));
    assert.equal(HostConfig.NetworkMode, 'none');
    assert.equal(HostConfig.ReadonlyRootfs, true);
    assert.equal(HostConfig.Privileged, false);
    assert.deepEqual(HostConfig.CapDrop, ['ALL']);
    assert.deepEqual(HostConfig.SecurityOpt, ['no-new-privileges=true']);
    assert.equal(HostConfig.Memory, 256 * 1024 * 1024);
    assert.equal(HostConfig.MemorySwap, HostConfig.Memory);
    assert.equal(HostConfig.PidsLimit, 32);
    assert.equal(HostConfig.NanoCpus, 1_000_000_000);
    assert.deepEqual(
      Mounts.map(({ Destination, RW }) => [Destination, RW]),
      [['/input', false]],
    );
    return transition({ sentinelFile });
  });
  assert.deepEqual(value, {
    credentialAbsent: true,
    sandboxReadDenied: true,
    hostReadDenied: true,
    writeDenied: true,
    childDenied: true,
    noExternalInterface: true,
    netDenied: true,
    html: 'A&B',
    time: 'ambiguous',
    uid: 65534,
    node: pins.isolateNode,
  });
  assert.equal(await readFile(sentinelFile, 'utf8'), 'synthetic-fs-sentinel');
  assert.deepEqual(containers(), before);
});

function fixtureTransport(scenario, requests = []) {
  return {
    async get(url, _signal, budget, representation) {
      requests.push({ url, representation, remaining: budget.remainingRequests-- });
      const page = scenario.responses.find((page) => page.url === url);
      assert.ok(page, `unexpected request: ${url}`);
      return {
        ...page,
        body: Buffer.from(page.body),
        attempts: 1,
        capture: { sha256: page.captureHash, bodyPath: 'unused', provenancePath: 'unused' },
      };
    },
  };
}

test('scheduled collection quarantines unavailable or source-timed-out generated providers while preserving last good facts', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(now) });
  const root = await mkdtemp(join(tmpdir(), 'ble-runtime-quarantine-'));
  const dist = new URL('../../apps/event-collector/dist/generated-venues/', import.meta.url);
  const bundle = syntheticBundle();
  bundle.slug = `ble-runtime-${randomUUID()}`;
  const slugRoot = fileURLToPath(new URL(bundle.slug, dist));
  const installRoot = join(slugRoot, bundle.version);
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
    await rm(slugRoot, { recursive: true, force: true });
  });
  await mkdir(installRoot, { recursive: true });

  const promotionHash = 'a'.repeat(64);
  const files = installationFiles(bundle, promotionHash);
  const receiptPath = join(installRoot, 'installation.json');
  for (const [path, body] of Object.entries(files)) {
    const name = path.split('/').at(-1).replace(/\.ts$/, '.js');
    await writeFile(join(installRoot, name), body);
  }
  const entry = {
    slug: bundle.slug,
    version: bundle.version,
    providerId: bundle.providerId,
    promotionHash,
    active: true,
  };
  const scenario = scenarios()[0];
  let loads = 0,
    requests = [],
    sourceDeadline,
    interruptedStage,
    failRemoval,
    monotonicMs = 0;
  const privateSentinel = 'synthetic-private-timeout-reason';
  const abortSource = () => sourceDeadline.abort(new DOMException(privateSentinel, 'TimeoutError'));
  generatedProviders.push({
    ...entry,
    async load() {
      loads++;
      const wrapper = await import(new URL(`${bundle.slug}/${bundle.version}/adapter.js`, dist));
      assert.equal(wrapper.adapter.definition.id, bundle.providerId);
      if (sourceDeadline) return wrapper;
      return { ...wrapper, adapter: createVenueAdapter(wrapper.bundle, syntheticTransition) };
    },
  });
  catalog.push(entry);
  t.after(() => {
    generatedProviders.pop();
    catalog.pop();
  });

  const legacyId = 'provider:badehaus';
  const legacyHome = 'https://badehaus-berlin.com/';
  const calendars = ['events', 'concerts', 'parties', 'highlights'];
  const eventUrl = legacyHome + 'events/fixture/';
  const dated = 'Mo. 30.11.2026 | 19:00 UHR';
  const card = `<div><div class="eventlistimg"></div><div class="nomargin"><p class="eventinfo">${dated}</p><h2><a href="${eventUrl}">Legacy replay show</a></h2><p>Fixture</p></div></div>`;
  const nav = calendars
    .map((name) => `<a class="button_slide" href="${legacyHome}${name}/">${name}</a>`)
    .join('');
  const legacyPages = new Map(
    calendars.map((name) => [
      `${legacyHome}${name}/`,
      `<h1>${name}</h1>${nav}<div class="em-list em-events-list">${['events', 'concerts'].includes(name) ? card : 'Keine Veranstaltungen'}</div>`,
    ]),
  );
  legacyPages.set(
    eventUrl,
    `<link rel="canonical" href="${eventUrl}"><div class="em-item em-item-single em-event em-event-single em-event-100"><div class="single-event-image-wrap"></div><h3>${dated}</h3><h1>Legacy replay show</h1><p>30.11.2026<br>Badehaus Berlin<br>Einlass 19:00 / Beginn 20:00</p></div>`,
  );
  t.mock.method(globalThis, 'fetch', () => assert.fail('no real fetch allowed'));
  t.mock.method(SourceTransport.prototype, 'get', async (url, signal, budget, representation) => {
    requests.push(url);
    if (url.startsWith(legacyHome)) {
      assert.ok(legacyPages.has(url), `unexpected legacy request: ${url}`);
      budget.remainingRequests--;
      const body = Buffer.from(legacyPages.get(url));
      return {
        url,
        status: 200,
        contentType: 'text/html',
        body,
        attempts: 1,
        capture: { sha256: digest(body), bodyPath: 'unused', provenancePath: 'unused' },
      };
    }
    if (interruptedStage === 'transport') {
      // Expire the host-owned source deadline during the first fetch, with no frame in flight.
      assert.equal(url, scenario.responses[0].url);
      budget.remainingRequests -= 2; // Two physical attempts, one broker call.
      monotonicMs += 23;
      abortSource();
      assert.equal(signal.reason, sourceDeadline.signal.reason);
      await Promise.resolve();
      monotonicMs += 41; // The broker is still unwinding after the worker was killed.
      throw signal.reason;
    }
    const page = await fixtureTransport(scenario).get(url, signal, budget, representation);
    if (sourceDeadline) {
      monotonicMs += 23;
      const { body } = page;
      Object.defineProperty(page, 'body', {
        configurable: true,
        get() {
          monotonicMs += 19;
          Object.defineProperty(page, 'body', { value: body });
          return body;
        },
      });
    }
    return page;
  });
  t.mock.method(console, 'log', () => {});
  const env = { GITHUB_EVENT_NAME: 'schedule', GITHUB_REF: 'refs/heads/main' };
  t.mock.property(process, 'env', env);
  const execFile = childProcess.execFile;
  const execute = promisify(execFile);
  let imagePrepared = true,
    inspections = 0;
  function offlineExec(...args) {
    return execFile(...args);
  }
  offlineExec[promisify.custom] = async (file, args, options) => {
    if (file !== '/usr/bin/docker') return execute(file, args, options);
    if (sourceDeadline && args[2] !== 'image') {
      const result = await execute(file, args, options);
      if (args[2] === 'create') monotonicMs += 11;
      if (args[2] === 'rm') monotonicMs += 47;
      // Report a removal failure without leaking a real test container.
      if (failRemoval && args[2] === 'rm') throw Error('synthetic container removal failure');
      return result;
    }
    assert.deepEqual(args, [
      '--host',
      'unix:///var/run/docker.sock',
      'image',
      'inspect',
      '--format',
      '{{.Os}}/{{.Architecture}}',
      HOSTED_TRANSITION_IMAGE,
    ]);
    assert.deepEqual(options.env, {
      PATH: '/usr/bin:/bin',
      HOME: '/nonexistent',
      DOCKER_CONFIG: '/nonexistent',
    });
    inspections++;
    if (!imagePrepared) throw Error('synthetic missing image');
    return { stdout: 'linux/amd64\n', stderr: '' };
  };
  childProcess.execFile = offlineExec;
  syncBuiltinESMExports();
  t.after(() => {
    childProcess.execFile = execFile;
    syncBuiltinESMExports();
  });

  const activationProjection = await defaultRegistry();
  assert.equal(inspections, 0, 'Activation projection must not probe Docker');
  assert.equal(loads, 0, 'Activation projection must not import a generated wrapper');
  const loadServices = async () => {
    const services = await defaultServices();
    const { registry } = services;
    assert.deepEqual(registry, activationProjection);
    // Keep the actual registry identities and actual legacy adapter; this fixture covers just two venues.
    registry.providers = registry.providers.filter((p) =>
      [legacyId, bundle.providerId].includes(p.id),
    );
    const selected = (key) => new Set(registry.providers.flatMap((p) => p[key]));
    registry.venues = registry.venues.filter((v) => selected('venueId').has(v.id));
    registry.sources = registry.sources.filter((s) => selected('sourceIds').has(s.id));
    const locations = new Set(registry.sources.flatMap((s) => s.servedLocationIds));
    registry.locations = registry.locations.filter((l) => locations.has(l.id));
    return { ...services, registry: ProviderRegistrySchema.parse(registry), clock: () => now };
  };
  const { registry, ...services } = await loadServices();
  const seed = join(root, 'seed');
  await mkdir(join(seed, 'data'), { recursive: true });
  const paths = {
    masterPath: join(seed, 'data/master.json'),
    reportDirectory: join(seed, 'data/runs'),
    captureDirectory: join(seed, 'captures'),
    ledgerDirectory: join(seed, 'ledgers'),
  };
  const seeded = await collect({ from: '2026-11-20' }, { ...services, registry, paths });
  assert.equal(
    seeded.summary.accepted,
    2,
    JSON.stringify(
      seeded.collection?.results.map((p) => [
        p.providerId,
        p.reasons,
        p.sources.flatMap((s) => s.diagnostics.map((d) => d.code)),
      ]) ?? seeded.diagnostics,
    ),
  );
  const savedFacts = seeded.master.sourceOccurrences.filter(
    (o) => o.identity.sourceId === 'source:synthetic',
  );
  assert.equal(savedFacts.length, 2);
  // Compare the scheduled run with prior publication of the same two venues, not the full web fixture.
  const prior = exportPublicSnapshot(seeded.master, { now });
  const bytes = Buffer.from(JSON.stringify(prior));
  const provenanceBytes = Buffer.from(
    JSON.stringify({
      sha256: digest(bytes),
      eventCount: prior.events.length,
      notices: prior.notices.length,
    }),
  );
  const receipt = JSON.parse(await readFile(receiptPath, 'utf8'));
  const validate = (bytes, options) => validateMaster(bytes, { ...options, registry });
  await assert.rejects(validateMaster(await readFile(paths.masterPath)), /reviewed migration/);

  const olderCore = digest('previous runtime core');
  const olderEngine = digest('previous engine');
  const timeoutCode = 'generated-transition-venue-rejected-source-timeout';
  const startupCases = [
    [null, {}],
    ['generated-runtime-mismatch', { runtimeCoreHash: olderCore }],
    ['generated-engine-mismatch', { runtimeCoreHash: olderCore, engineHash: olderEngine }],
    ['generated-runtime-image-unavailable', {}],
    ['generated-runtime-host-unsupported', {}],
    [timeoutCode, {}, 'transport'],
    [timeoutCode, {}, 'guestRoundTrip'],
    [timeoutCode, {}, 'close'],
    [timeoutCode, {}, 'close', true],
  ];
  for (const [code, overrides, stage, removalFailure] of startupCases) {
    const name = removalFailure
      ? 'container removal failure stops the run'
      : stage
        ? `${code} during ${stage}`
        : (code ?? 'matching runtime');
    await t.test(name, async (st) => {
      if (stage) {
        interruptedStage = stage;
        failRemoval = removalFailure;
        sourceDeadline = new AbortController();
        monotonicMs = 0;
        st.mock.method(performance, 'now', () => monotonicMs);
        st.after(() => {
          sourceDeadline = interruptedStage = failRemoval = undefined;
        });
        const timeout = AbortSignal.timeout;
        st.mock.method(AbortSignal, 'timeout', (ms) =>
          ms === bundle.registry.sources[0].maxDurationMs ? sourceDeadline.signal : timeout(ms),
        );
        const spawn = childProcess.spawn;
        const spawnMock = st.mock.method(childProcess, 'spawn', (file, args, options) => {
          const child = spawn(file, args, options);
          if (file === '/usr/bin/docker' && args[2] === 'start') {
            const write = child.stdin.write.bind(child.stdin);
            let ready = false;
            child.stdin.write = (frame) => {
              const result = write(frame);
              if (!ready) {
                ready = true;
                monotonicMs += 13;
              } else if (frame === 'null\n') {
                monotonicMs += 37;
                if (stage === 'close') abortSource();
              } else {
                monotonicMs += 31;
                if (stage === 'guestRoundTrip') abortSource();
              }
              return result;
            };
          }
          return child;
        });
        syncBuiltinESMExports();
        st.after(() => {
          spawnMock.mock.restore();
          syncBuiltinESMExports();
        });
      }
      env.RUNNER_TEMP = await mkdtemp(join(root, 'scheduled-'));
      const blobs = new Map();
      let writes = 0;
      const store = {
        get: (key) => blobs.get(key) ?? null,
        put(key, bytes, etag) {
          assert.equal(blobs.get(key)?.etag ?? null, etag);
          blobs.set(key, { bytes: Buffer.from(bytes), etag: String(++writes), uploadedAt: now });
        },
        usedBytes: () => [...blobs.values()].reduce((n, b) => n + b.bytes.length, 0),
      };
      const previous = await publishSnapshot(store, null, bytes, provenanceBytes, {
        bytes,
        provenanceBytes,
      });
      await saveObjectCheckpoint({
        store,
        root: seed,
        base: null,
        sourceCommit: 'a'.repeat(40),
        bootstrap: true,
        now,
        validateMaster: validate,
        budget: new TransferBudget(32 * 1024 ** 2),
      });
      const runtimeCoreHash = overrides.runtimeCoreHash ?? receipt.runtimeCoreHash;
      await writeFile(
        receiptPath,
        JSON.stringify({
          ...receipt,
          ...overrides,
          runtimeContractHash: digest(
            canonical({ core: runtimeCoreHash, helperClosureHash: receipt.helperClosureHash }),
          ),
        }),
      );
      if (code === 'generated-runtime-host-unsupported')
        st.mock.property(process.versions, 'node', '26.13.0');
      imagePrepared = code !== 'generated-runtime-image-unavailable';
      loads = inspections = 0;
      requests = [];
      if (removalFailure) {
        const before = writes;
        await assert.rejects(runCollection({ loadServices, createStore: () => store }), {
          message: `generated-transition-isolation-failed: close lifecycle (${bundle.providerId})`,
        });
        assert.ok(sourceDeadline.signal.aborted, 'cleanup failure follows a close deadline');
        assert.equal(writes, before, 'checkpoint and publication must stay unchanged');
        return;
      }
      assert.equal(await runCollection({ loadServices, createStore: () => store }), undefined);
      const summaryText = await readFile(join(env.RUNNER_TEMP, 'publication/summary.json'), 'utf8');
      assert.ok(!summaryText.includes(privateSentinel));
      assert.ok(!summaryText.includes(scenario.responses[0].url));
      const summary = JSON.parse(summaryText);
      const pointer = await readPublicationPointer(store);
      assert.equal(pointer.previous, previous);
      assert.equal(pointer.current, summary.publicationKey);
      const { snapshot, provenanceBytes: publishedProvenance } = await readSnapshotPublication(
        store,
        pointer,
      );
      assert.ok(snapshot.events.some((event) => event.title === 'Legacy replay show'));
      assert.equal(summary.checkpointSequence, 2);
      assert.equal(summary.collection.accepted, code === null ? 2 : 1);
      assert.deepEqual(
        summary.failedProviders,
        code ? [{ providerId: bundle.providerId, codes: [code] }] : [],
      );
      // Different controlled waits produce different buckets; transport wait is not a guest exchange.
      const sourceId = 'source:synthetic';
      const timing = {
        transport: [2, 0, 23, 0, 0],
        guestRoundTrip: [1, 19, 23, 31, 0],
        close: [2, 38, 46, 62, 37],
      }[stage];
      assert.deepEqual(
        summary.isolationRejections,
        timing
          ? [
              {
                providerId: bundle.providerId,
                phase: stage === 'close' ? 'close' : 'frame',
                reason: 'source-timeout',
                sourceTiming: {
                  sourceId,
                  interruptedStage: stage,
                  transportAttempts: timing[0],
                  elapsedMs: {
                    setup: 11,
                    ready: 13,
                    host: timing[1],
                    transport: timing[2],
                    guestRoundTrip: timing[3],
                    close: timing[4],
                    cleanup: stage === 'transport' ? 88 : 47,
                  },
                },
              },
            ]
          : [],
      );
      assert.deepEqual(
        JSON.parse(publishedProvenance).isolationRejections,
        timing
          ? [
              {
                providerId: bundle.providerId,
                phase: stage === 'close' ? 'close' : 'frame',
                reason: 'source-timeout',
              },
            ]
          : [],
      );
      const detailedReport = await readFile(
        join(env.RUNNER_TEMP, 'collector-state/data/runs', digest(summary.runId) + '.json'),
        'utf8',
      );
      const incident = await readFile(
        join(env.RUNNER_TEMP, 'collection-incidents/summary.json'),
        'utf8',
      );
      for (const privateReport of [detailedReport, incident]) {
        assert.doesNotMatch(
          privateReport,
          /"(?:isolationSourceTimings|sourceTiming|interruptedStage)"\s*:/,
        );
        assert.ok(!privateReport.includes(privateSentinel));
      }
      assert.equal(loads, code === null || stage ? 1 : 0);
      assert.equal(inspections, code === 'generated-runtime-host-unsupported' ? 0 : 1);
      assert.deepEqual(requests, [
        ...legacyPages.keys(),
        ...(code === null || stage === 'close'
          ? scenario.responses.map((page) => page.url)
          : stage
            ? [scenario.responses[0].url]
            : []),
      ]);
      const restored = await validate(
        await readFile(join(env.RUNNER_TEMP, 'collector-state/data/master.json')),
      );
      if (code)
        assert.deepEqual(
          restored.sourceOccurrences.filter((o) => o.identity.sourceId === 'source:synthetic'),
          savedFacts,
        );
    });
  }
  const stale = {
    ...receipt,
    runtimeCoreHash: olderCore,
    engineHash: olderEngine,
    runtimeContractHash: digest(
      canonical({ core: olderCore, helperClosureHash: receipt.helperClosureHash }),
    ),
  };
  for (const corrupt of [
    { ...receipt, engineHash: olderEngine }, // The genuine current core already binds the current engine.
    { ...stale, bundleHash: digest('different bundle') },
    { ...stale, runtimeContractHash: receipt.runtimeContractHash },
  ]) {
    await writeFile(receiptPath, JSON.stringify(corrupt));
    await assert.rejects(
      runCollection({
        loadServices,
        createStore: () => assert.fail('corrupt installation reached checkpoint'),
      }),
      /installation integrity mismatch/,
    );
  }
});

test('installed graph preserves fixture replay outputs, scoped transport requests and fresh module state', async () => {
  const bundle = syntheticBundle();
  bundle.parser.code =
    'const instance = {calls:0};\n' +
    bundle.parser.code.replace(
      'const data=',
      'if (instance.calls++ !== input.state.pages) throw Error("unexpected-instance-state");\n const data=',
    );
  const registry = generatedVenueRegistry(bundle);
  const adapter = createGeneratedAdapter(bundle, {
    fresh() {
      assert.fail('legacy factory ran on host');
    },
  });
  const before = containers();
  for (const scenario of scenarios()) {
    const requests = [];
    const { runId, scope } = scenarioInput(scenario);
    const result = await adapter.collect(
      { runId, scope },
      { clock: () => now, transport: fixtureTransport(scenario, requests) },
    );
    assert.deepEqual(
      result.sources,
      [{ ...scenario.expected.source, adapterVersion: registry.sources[0].adapterVersion }],
      scenario.id,
    );
    assert.deepEqual(
      requests,
      scenario.expected.requests.map(({ url, representation }, index) => ({
        url,
        representation,
        remaining: 8 - index,
      })),
    );
  }
  assert.deepEqual(containers(), before);
});

test('rejects isolate Node or helper mismatch, truncated or oversized frames, and cancellation without retaining containers', async (t) => {
  const before = containers();
  const harmless = 'export function transition() { return {}; }';
  const wrongNode = t.mock.property(pins, 'isolateNode', '0.0.0');
  try {
    await assert.rejects(
      withHostedTransition(harmless, deadline(), () =>
        assert.fail('wrong isolate Node reached parser'),
      ),
      GeneratedTransitionIsolationError,
    );
  } finally {
    wrongNode.mock.restore();
  }
  await assert.rejects(
    withHostedTransition(
      harmless,
      deadline(),
      () => assert.fail('helper mismatch reached parser'),
      '0'.repeat(64),
    ),
    GeneratedTransitionIsolationError,
  );
  await assert.rejects(
    withHostedTransition(harmless, deadline(), (fn) => fn({ body: 'x'.repeat(16777216) })),
    { reason: 'input-size', venueScoped: true },
  );
  await assert.rejects(
    withHostedTransition('export function transition() { process.exit(0); }', deadline(), (fn) =>
      fn({}),
    ),
    { reason: 'protocol', venueScoped: false },
  );
  await assert.rejects(
    withHostedTransition(
      'export function transition() { return "x".repeat(8388609); }',
      deadline(),
      (fn) => fn({}),
    ),
    { reason: 'output-size', venueScoped: true },
  );
  const signal = new AbortController();
  await assert.rejects(
    withHostedTransition(
      'export async function transition() { return new Promise(() => {}); }',
      signal.signal,
      (fn) => {
        setTimeout(() => signal.abort(), 30);
        return fn({});
      },
    ),
    { reason: 'cancelled', venueScoped: false },
  );
  assert.deepEqual(containers(), before);
});

test('a six-second ready reply is allowed, but a six-second transition frame is not', async (t) => {
  const before = containers();
  const spawn = childProcess.spawn;
  let starts = 0;
  t.mock.method(childProcess, 'spawn', (file, args, options) => {
    if (file !== '/usr/bin/docker' || args[2] !== 'start') return spawn(file, args, options);
    const readyDelay = starts++ === 0 ? 6000 : 0;
    return spawn(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
      import { createInterface } from 'node:readline';
      import { setTimeout } from 'node:timers/promises';
      for await (const line of createInterface({ input: process.stdin })) {
        const value = JSON.parse(line);
        if (typeof value === 'string') {
          await setTimeout(${readyDelay});
          console.log('{"ready":true}');
        } else if (value === null) {
          console.log('{"closed":true}');
          break;
        } else {
          if (value.slow) await setTimeout(6000);
          console.log('{"value":42}');
        }
      }
    `,
      ],
      options,
    );
  });
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  const parser = 'export function transition() { return 42; }';
  assert.equal(await withHostedTransition(parser, deadline(), (fn) => fn({})), 42);
  await assert.rejects(
    withHostedTransition(parser, deadline(), (fn) => fn({ slow: true })),
    {
      message: 'generated-transition-isolation-failed',
      phase: 'frame',
      reason: 'timeout',
      venueScoped: true,
    },
  );
  assert.deepEqual(containers(), before);
});

test('a truncated installed parser protocol cannot change a restored master, private checkpoint, or publication', async (t) => {
  const before = containers();
  const root = await mkdtemp(join(tmpdir(), 'ble-transition-checkpoint-'));
  const seed = join(root, 'seed');
  const masterPath = join(seed, 'data', 'master.json');
  const blobs = new Map();
  const writes = [];
  const store = {
    async get(key) {
      return blobs.get(key) ?? null;
    },
    async put(key, bytes, etag) {
      assert.equal(blobs.get(key)?.etag ?? null, etag);
      writes.push(key);
      blobs.set(key, { bytes: Buffer.from(bytes), etag: String(writes.length), uploadedAt: now });
    },
    async usedBytes() {
      return [...blobs.values()].reduce((sum, entry) => sum + entry.bytes.length, 0);
    },
  };
  t.after(async () => {
    delete process.env.RUNNER_TEMP;
    await rm(root, { recursive: true, force: true });
  });
  t.mock.method(globalThis, 'fetch', () => assert.fail('only synthetic transport is permitted'));
  process.env.RUNNER_TEMP = root;
  const bundle = syntheticBundle(),
    scenario = scenarios()[0],
    registry = generatedVenueRegistry(bundle);
  const scopedServices = (parserBundle, requests) => {
    const adapter = createGeneratedAdapter(parserBundle);
    return {
      registry,
      clock: () => now,
      adapters: {
        [bundle.providerId]: {
          ...adapter,
          collect: (request, runtime) =>
            adapter.collect(request, {
              ...runtime,
              transport: fixtureTransport(scenario, requests),
            }),
        },
      },
    };
  };
  await mkdir(join(seed, 'data'), { recursive: true });
  const seeded = await collect(
    { from: '2026-11-20' },
    {
      ...scopedServices(bundle),
      paths: {
        masterPath,
        reportDirectory: join(seed, 'data', 'runs'),
        captureDirectory: join(seed, 'captures'),
        ledgerDirectory: join(seed, 'ledgers'),
      },
    },
  );
  assert.equal(seeded.committed, true, JSON.stringify(seeded.diagnostics));
  assert.equal(seeded.summary.accepted, 1);
  const masterBytes = await readFile(masterPath);
  await assert.rejects(validateMaster(masterBytes), /reviewed migration/);
  await saveObjectCheckpoint({
    store,
    root: seed,
    base: null,
    sourceCommit: 'a'.repeat(40),
    bootstrap: true,
    now,
    validateMaster: (bytes, options) => validateMaster(bytes, { ...options, registry }),
    budget: new TransferBudget(32 * 1024 ** 2),
  });
  const writeCount = writes.length;
  const requests = [];
  const spawn = childProcess.spawn;
  t.mock.method(childProcess, 'spawn', (file, args, options) => {
    if (file !== '/usr/bin/docker' || args[2] !== 'start') return spawn(file, args, options);
    return spawn(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
      import { createInterface } from 'node:readline';
      for await (const line of createInterface({ input: process.stdin })) {
        if (typeof JSON.parse(line) === 'string') console.log('{"ready":true}');
        else { console.log('not a JSON frame'); break; }
      }
    `,
      ],
      options,
    );
  });
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  await assert.rejects(
    runCollection({
      loadServices: () => scopedServices(bundle, requests),
      createStore: () => store,
    }),
    { message: `generated-transition-isolation-failed: frame protocol (${bundle.providerId})` },
  );
  assert.equal(
    requests.length,
    1,
    'failure occurred after legitimate host fetch, before the second page',
  );
  assert.equal(writes.length, writeCount);
  assert.deepEqual(
    await readFile(join(root, 'collector-state', 'data', 'master.json')),
    masterBytes,
  );
  await assert.rejects(readFile(join(root, 'publication', 'events.public.json')), {
    code: 'ENOENT',
  });
  assert.deepEqual(containers(), before);
});
