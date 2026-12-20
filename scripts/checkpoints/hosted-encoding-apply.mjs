import { runIsolatedR2EncodingOperator } from './isolated-encoding-r2.mjs';
import { sha256 } from './store.mjs';

/**
 * Apply-only entry point for a future trusted Actions job. No CLI or default grant source.
 * The host adapter must authenticate the job and redeem a single-use grant after verifying
 * independent approval, fresh main, trusted time and service-side writer exclusion. It must
 * never derive the grant or approval from dispatch inputs or generic CI credentials.
 */
export async function runHostedEncodingApply(
  { eventName, ref, attempt, runId, commit, cwd, scratchParent },
  { redeemApprovedGrant, requestHandler } = {},
) {
  if (
    eventName !== 'workflow_dispatch' ||
    ref !== 'refs/heads/main' ||
    attempt !== '1' ||
    typeof runId !== 'string' ||
    !runId ||
    /[^0-9]/.test(runId) ||
    typeof commit !== 'string' ||
    commit.length !== 40 ||
    /[^a-f0-9]/.test(commit)
  )
    throw Error('Hosted encoding apply requires a first-attempt main dispatch');

  let grant;
  try {
    grant = await redeemApprovedGrant?.({ runId, commit });
  } catch {
    throw Error('Hosted encoding apply could not redeem an approved grant');
  }
  if (!grant) throw Error('Hosted encoding apply requires an external grant');
  const {
    freshMainCommit,
    storageTargetSha256,
    connection,
    authority,
    referenceTime,
    window,
    approval,
  } = grant;
  if (!approval) throw Error('Hosted encoding apply requires independent plan approval');
  if (freshMainCommit !== commit) throw Error('Hosted encoding apply requires fresh main');
  if (
    !connection?.accountId ||
    !connection.bucket ||
    sha256(`r2-eu:${connection.accountId}:${connection.bucket}`) !== storageTargetSha256
  )
    throw Error('Hosted encoding apply requires the approved storage target');

  try {
    await runIsolatedR2EncodingOperator(
      {
        mode: 'apply',
        operatorCommit: commit,
        cwd,
        scratchParent,
        connection,
        authority,
        referenceTime,
        window,
        approval,
      },
      { requestHandler },
    );
  } catch (error) {
    // Only the fixed CAS disposition can leave this boundary. Never forward the plan,
    // authority, transfer evidence, backend text or error cause to the workflow.
    const cas = error.evidence?.cas;
    throw Error(
      `Hosted encoding apply stopped (CAS ${['not-attempted', 'committed', 'rejected'].includes(cas) ? cas : 'unknown'})`,
    );
  }
  return 'verified';
}
