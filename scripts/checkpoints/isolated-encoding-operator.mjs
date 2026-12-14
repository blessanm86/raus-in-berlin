import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { stableJson } from '../../apps/event-collector/dist/storage/master.js';
import { transitionCheckpointEncoding } from './encoding-transition.mjs';
import { objectLatestKey } from './objects.mjs';
import { sha256 } from './store.mjs';

const hash = (value, length) =>
  typeof value === 'string' && value.length === length && !/[^a-f0-9]/.test(value);
function utc(value) {
  const ms = typeof value === 'string' ? Date.parse(value) : NaN;
  if (!Number.isFinite(ms) || new Date(ms).toISOString() !== value) throw Error();
  return ms;
}

function requireCurrentCheckout(cwd, operatorCommit) {
  if (!cwd || !hash(operatorCommit, 40)) throw Error();
  const git = (...args) =>
    execFileSync('git', ['-c', 'core.fsmonitor=false', ...args], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        PATH: process.env.PATH,
        GIT_ALLOW_PROTOCOL: '',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_NO_LAZY_FETCH: '1',
        GIT_OPTIONAL_LOCKS: '0',
      },
    }).trim();
  if (
    git('rev-parse', '--verify', 'HEAD') !== operatorCommit ||
    git('rev-parse', '--verify', 'refs/remotes/origin/main') !== operatorCommit ||
    git('status', '--porcelain=v1', '--untracked-files=all', '--ignore-submodules=none')
  )
    throw Error();
}

/** Offline entry point. No CLI, storage discovery, credentials, receipts or remote Git access. */
export async function runIsolatedEncodingOperator({
  mode,
  cwd,
  operatorCommit,
  referenceTime,
  window,
  approval,
  authority,
  storageTargetSha256,
  store,
  scratchParent,
  loadScheduledRegistry,
  now = Date.now,
}) {
  let scratch, result, blockedWrite;
  let evidence = { stage: 'checkout', cas: 'not-attempted' };
  const stopped = () =>
    Object.assign(
      Error(`Isolated encoding operator stopped at ${evidence.stage} (CAS ${evidence.cas})`),
      {
        evidence,
      },
    );
  try {
    requireCurrentCheckout(cwd, operatorCommit);
    evidence.stage = 'window';
    const { opensAt, expiresAt, exclusionSha256 } = window ?? {};
    const opens = utc(opensAt);
    const expires = utc(expiresAt);
    const reference = utc(referenceTime);
    if (!hash(exclusionSha256, 64) || reference < opens || reference >= expires) throw Error();
    let notBefore = reference;
    const requireOpenWindow = () => {
      const clock = now();
      if (!Number.isFinite(clock) || clock < notBefore || clock >= expires) throw Error();
      return clock;
    };
    const checkedAt = requireOpenWindow();
    const writerWindowSha256 = sha256(stableJson({ opensAt, expiresAt, exclusionSha256 }));

    evidence.stage = 'approval';
    const writing = mode === 'apply';
    const { planSha256, approvedAt } = approval ?? {};
    if (writing) {
      const reviewedAt = utc(approvedAt);
      if (!hash(planSha256, 64) || reviewedAt < reference || reviewedAt > checkedAt) throw Error();
      notBefore = reviewedAt;
    } else if (mode !== 'plan' || approval !== undefined) throw Error();

    evidence.stage = 'scratch';
    scratch = await mkdtemp(join(scratchParent, 'encoding-rehearsal-'));
    evidence.stage = 'transition';
    result = await transitionCheckpointEncoding({
      mode,
      root: join(scratch, 'transition'),
      operatorCommit,
      referenceTime,
      authority,
      storageTargetSha256,
      writerWindowSha256,
      ...(writing && { reviewedPlanSha256: planSha256, writerWindowConfirmed: true }),
      loadScheduledRegistry,
      store: {
        get: (...args) => store.get(...args),
        usedBytesWithRescanHeadroom: () => store.usedBytesWithRescanHeadroom(),
        ...(writing && {
          inventory: () => store.inventory(),
          put(key, bytes, etag) {
            if (blockedWrite) throw Error();
            let stage = 'checkout';
            try {
              requireCurrentCheckout(cwd, operatorCommit);
              stage = 'write-window';
              requireOpenWindow();
            } catch {
              blockedWrite = {
                stage,
                blockedWrite: key === objectLatestKey ? 'pointer-cas' : 'manifest-upload',
              };
              throw Error();
            }
            return store.put(key, bytes, etag);
          },
        }),
      },
    });
    if (!writing) {
      evidence.stage = 'window';
      requireOpenWindow();
    }
  } catch (error) {
    if (error.evidence) {
      const { stage, cas, planSha256, transfer } = error.evidence;
      evidence = { stage, cas, planSha256, transfer };
    }
    // The transition marks a started pointer operation as unknown. A refusal
    // here never calls storage, so no CAS could have happened.
    if (blockedWrite) evidence = { ...evidence, ...blockedWrite, cas: 'not-attempted' };
    throw stopped();
  } finally {
    if (scratch) {
      try {
        await rm(scratch, { recursive: true, force: true });
      } catch {
        evidence = { ...evidence, stage: 'cleanup', cas: result?.cas ?? evidence.cas };
        throw stopped();
      }
    }
  }
  const { stage, cas, planSha256, transfer, plan } = result;
  return { stage, cas, planSha256, transfer, ...(mode === 'plan' && { plan }) };
}
