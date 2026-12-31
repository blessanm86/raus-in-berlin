import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { createMaintenanceStore } from '../../apps/event-collector/dist/maintenance/candidates.js';
import { readIncidentHandoff } from '../checkpoints/incident-handoff.mjs';
import { readLatestObjects, readObjectManifest, TransferBudget } from '../checkpoints/objects.mjs';
import { recoveryBytes } from '../checkpoints/retained-evidence.mjs';
import { git } from '../model-policy/verify-repair-merge.mjs';
import { coordinatorJournal } from './coordinator-journal.mjs';
import { api, readIncidentRouting } from './incident-brief.mjs';
import { reportPath } from './object-paths.mjs';
import { readRecoveryReport, repairLeads } from './recovery-report.mjs';
import { repairIncident } from './repair-incident.mjs';

// Discover a pin, never an alternate source of authority. The ordinary reader independently
// proves introduction, adjacency, provenance, retention and the exact adapter prior.
async function introduction(store, routing, budget) {
  const latest = await readLatestObjects(store, { budget, diskCache: false });
  const path = reportPath(routing.collectorRunId);
  let hash = latest.pointer.manifest.sha256;
  let current = latest.manifest;
  if (!current.files.some((f) => f.path === path)) return;
  for (const ref of latest.manifest.retained) {
    const previous = await readObjectManifest(store, ref.manifest, budget, false);
    if (!previous.files.some((f) => f.path === path))
      return current.sourceCommit === routing.headSha ? hash : undefined;
    hash = ref.manifest.sha256;
    current = previous;
  }
}

// Called from the single trusted coordinator. A report is only a lead; re-read the exact
// first attempt, latest issue observation and private evidence before dispatch and staging.
export async function consumeRepairQueue({ plans, target, pricing, directory, connect }) {
  const repository = git(process.cwd(), 'rev-parse', '--show-toplevel');
  const baseCommit = git(repository, 'rev-parse', 'HEAD');
  const report = await readRecoveryReport({ request: api });
  const leads = repairLeads(
    report,
    plans.map((plan) => plan.recipe.installed.bundle.providerId),
  );
  if (!target)
    return {
      status: leads.length ? 'review' : 'idle',
      leads,
      queued: report.queue.length,
      gaps: report.gaps.length,
    };
  const lead = leads.find(
    ({ providerId, run, issue }) =>
      providerId === target.providerId && run === target.run && issue === target.issue,
  );
  if (!lead) return { status: 'parked', reason: 'not-current' };
  const { providerId, run, issue } = lead;
  const plan = plans.find((p) => p.recipe.installed.bundle.providerId === providerId);
  const { bundle, registry } = plan.recipe.installed;
  const { slug, version } = bundle;
  const catalog = JSON.parse(
    await readFile(
      join(repository, 'apps/event-collector/src/generated-venues', slug, 'catalog.json'),
      'utf8',
    ),
  );
  const active = catalog.rows.filter((row) => row.active && row.providerId === providerId);
  if (
    active.length !== 1 ||
    active[0].version !== version ||
    active[0].promotionHash !== plan.predecessorPromotionHash
  )
    return { status: 'parked', reason: 'obsolete-plan' };

  async function currentRoute() {
    const routing = await readIncidentRouting(run, 1);
    const route = routing.routes.find((row) => row.providerId === providerId);
    if (
      !routing.collectorRunId ||
      route?.routeAtRun !== 'investigate-isolated' ||
      route.current?.issueState !== 'open' ||
      route.current.issue !== issue ||
      !route.current.latestObservationVerified ||
      route.firstDiagnostic !== plan.recipe.failure ||
      route.adapterVersion !== registry.sources[0].adapterVersion ||
      route.httpStatus !== 200 ||
      api(`actions/runs/${run}`).run_attempt !== 1 ||
      api('git/ref/heads/main').object.sha !== baseCommit
    )
      return;
    assert.equal(git(repository, 'rev-parse', 'HEAD'), baseCommit);
    assert.equal(git(repository, 'status', '--porcelain'), '');
    return routing;
  }
  const initial = await currentRoute();
  if (!initial) return { status: 'parked', reason: 'not-current' };
  const origin = { workflowRun: run, headSha: initial.headSha, runId: initial.collectorRunId };
  const { store, apiKey, close } = await connect();
  try {
    const discovery = new TransferBudget(recoveryBytes);
    const manifestSha256 = await introduction(store, initial, discovery);
    if (!manifestSha256) return { status: 'parked', reason: 'checkpoint-unavailable' };
    const readCurrent = async () => {
      const routing = await currentRoute();
      if (!routing) return;
      return readIncidentHandoff({
        store,
        origin: { ...origin, manifestSha256 },
        routing,
        providerId,
        checkpointKind: 'ordinary',
        now: new Date().toISOString(),
        budget: new TransferBudget(recoveryBytes - discovery.reservedBytes),
      });
    };
    const outputDirectory = join(directory, `review-${run}-${slug}`);
    const result = await repairIncident({
      plan,
      pricing,
      apiKey,
      readCurrent,
      repository,
      baseCommit,
      outputDirectory,
      store: createMaintenanceStore(
        join(directory, '.local/event-collector/maintenance', `${run}-${slug}`),
      ),
      journalStore: coordinatorJournal(join(directory, 'journal.json')),
      compilerDirectory: join(
        dirname(
          createRequire(import.meta.resolve('typescript/package.json')).resolve(
            '@typescript/typescript-linux-x64/package.json',
          ),
        ),
        'lib',
      ),
    });
    return { ...result, run, issue, providerId };
  } finally {
    close();
  }
}
