import { runIsolatedEncodingOperator } from './isolated-encoding-operator.mjs';
import { privateR2Store, r2Client } from './r2.mjs';
import { limits, sha256 } from './store.mjs';

/** Inert library entry point. The optional transport is for offline qualification only. */
export async function runIsolatedR2EncodingOperator(
  {
    connection,
    mode,
    cwd,
    operatorCommit,
    referenceTime,
    window,
    approval,
    authority,
    scratchParent,
  },
  { requestHandler } = {},
) {
  let client, store, result, usedBytes;
  let failure;
  try {
    const { accountId, bucket, accessKeyId, secretAccessKey, sessionToken } = connection ?? {};
    if (
      ![accountId, bucket, accessKeyId, secretAccessKey].every(
        (v) => typeof v === 'string' && v.trim(),
      )
    )
      throw Error();
    const hasSession = Object.hasOwn(connection, 'sessionToken');
    if (hasSession && mode !== 'plan') throw Error();
    client = r2Client(
      {
        R2_ACCOUNT_ID: accountId,
        R2_BUCKET: bucket,
        R2_ACCESS_KEY_ID: accessKeyId,
        R2_SECRET_ACCESS_KEY: secretAccessKey,
      },
      { requestHandler, ...(hasSession && { sessionToken }) },
    );
    const writing = mode === 'apply';
    store = privateR2Store({
      client,
      bucket,
      readOnly: !writing,
      limits: { head: 0, delete: 0, put: writing ? 2 : 0 },
    });
    result = await runIsolatedEncodingOperator({
      mode,
      cwd,
      operatorCommit,
      referenceTime,
      window,
      approval,
      authority,
      scratchParent,
      storageTargetSha256: sha256(`r2-eu:${accountId}:${bucket}`),
      store: {
        get: store.get,
        async usedBytesWithRescanHeadroom() {
          usedBytes = await store.usedBytesWithRescanHeadroom();
          return usedBytes;
        },
        ...(writing && { inventory: store.inventory, put: store.put }),
      },
    });
  } catch (error) {
    failure = (store && error.evidence) || { stage: 'connection', cas: 'not-attempted' };
  } finally {
    try {
      client?.destroy();
    } catch {
      const { cas, planSha256, transfer } = result ?? failure;
      failure = { stage: 'connection-cleanup', cas, planSha256, transfer };
    }
  }

  const totals = {
    ...(store && { r2Usage: store.usage() }),
    quota: { limitBytes: limits.store, ...(usedBytes !== undefined && { usedBytes }) },
  };
  if (failure)
    throw Object.assign(
      Error(`Isolated R2 encoding operator stopped at ${failure.stage} (CAS ${failure.cas})`),
      { evidence: { ...failure, ...totals } },
    );
  return { ...result, ...totals };
}
