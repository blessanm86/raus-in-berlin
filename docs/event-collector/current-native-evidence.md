# Current V2 native evidence recovery

BLE-302 adds a local operator for one exact current V2 authority and one retained run. It finds randomly named native response sidecars by exact requested URL and body SHA-256. A plan may select up to eight responses across providers in that run. Each selected response needs a unique original sidecar and a matching visit and capture reference for the pinned source in the committed detailed report. The operator preserves original sidecar bytes and can include the original body.

## Review the plan

Use a private ignored plan file. The example below describes the November 24 Privatclub evidence shape from BLE-270. Its authority pin was last recorded during the earlier evidence audit. Confirm the current manifest and all plan bytes before approval. The example does not grant execution approval.

```json
{
  "schemaVersion": 1,
  "currentManifestSha256": "c69eaa2dcfeaabfbfa2ac2431ad34ca8512e80e4b6201f5d7aeb8c0ff4b018e4",
  "sourceRunId": "run:4f6cca0b-fad0-4b3f-885b-c80c99bd4b5a",
  "originalReport": {
    "path": "data/runs/c56a9b180ddce7a533bba386049767c55c014565571be44f57d70e32b2c3927a.json",
    "sha256": "a415e6a949d43fe7a59d5ff1507809844067cba353b10ab1057a36b7c244573d"
  },
  "selections": [
    {
      "providerId": "provider:privatclub",
      "sourceId": "source:privatclub-programme",
      "requestedUrl": "https://privatclub-berlin.de/",
      "responseSha256": "8ef0297b1435c4b648fbb0afb84aaa44210949fa8c24a6c24c7a1d0644c5020e",
      "exportBody": false
    }
  ],
  "bounds": {
    "maxAttempts": 1,
    "maxTransferBytes": 33554432,
    "maxUniquePackedOrReportObjects": 16,
    "maxRunProvenanceEntriesInspected": 1024,
    "maxDecodedBytes": 67108864,
    "storageWrites": 0,
    "venueRequests": 0,
    "modelCalls": 0,
    "publications": 0
  }
}
```

The report path is derived from the exact run ID. The reader allows the V2 latest pointer, the pinned current manifest, and up to 16 distinct report or selected pack objects. It enumerates at most 1,024 logical sidecar paths under that run's directory. A selected pack may contain other slices. Only the required slices are materialized, and only selected evidence is exported. The 32 MiB transfer cap reserves room for a fresh final pointer read. Selected objects and materialized slices each have a 64 MiB decoded ceiling. Authority drift, including a changed pointer ETag with the same manifest, stops the operation.

Set `exportBody` to false when an exact local copy is already available. The operator still requires the body’s authenticated manifest entry and checks its size against the sidecar. It materializes the body only for selections with `exportBody: true`. With false, an object can still arrive as part of a pack required for other selected slices.

## Run after separate approval

Review the exact clean operator commit, plan file SHA-256, selection, and fresh private destination. Install the frozen dependencies before credential injection and run from the reviewed checkout with Node 24.22.0. Use the existing Infisical credential injection to supply the dedicated private Blob credential as `BLOB_READ_WRITE_TOKEN` to this local command. Create the output parent with mode `0700` and use a new child name.

```bash
CURRENT_NATIVE_EVIDENCE_APPROVED=true \
CURRENT_NATIVE_EVIDENCE_HEAD='<exact reviewed operator commit>' \
CURRENT_NATIVE_EVIDENCE_PLAN='<absolute private plan path>' \
CURRENT_NATIVE_EVIDENCE_PLAN_SHA256='<exact reviewed SHA-256 of plan file bytes>' \
CURRENT_NATIVE_EVIDENCE_OUTPUT='<absolute fresh child of an owner-only directory>' \
node scripts/checkpoints/recover-current-native-evidence.mjs
```

Run once under that approval. The operator uses the existing GET-only reader with retry count zero. Success publishes one complete owner-only directory after the final authority check. On ordinary failure the directory is absent and scratch is removed. If the process is interrupted externally, inspect and clean any incomplete private scratch under the output parent according to the evidence handling policy. A stopped operation ends the approval. A changed authority requires a newly reviewed plan.

## Verify and hand off

Require exit status zero and check `receipt.json` against the reviewed manifest, run, report pin and selected URL and hash pairs. Verify the hash of each `response-N.provenance.json` and the byte count and SHA-256 of each exported or previously retained body. Read the original sidecar for the final URL, HTTP status, content type, request Accept, capture time, attempts, permitted pagination headers and source runtime. The detailed report supplies the run and source binding, visits, references and request counts. It does not supply individual response envelopes.

`authenticated-subset` identifies exact evidence for selected requests, such as the two diagnostic responses from Tempodrom’s 152-request November 24 run. `full-native-request-graph` means the selection accounts for the source’s reported visits, capture references and wire attempt total. A full failed graph still needs independent replay and acceptance review. The output omits the full report, masters and sibling sidecars. Keep the directory in private evidence storage and share the receipt and file digests with the authorized reviewer.

The existing `object-evidence.test.mjs` safeguard covers the seven-selection November 24 shape with synthetic bodies, optional body export, original bytes, redirect metadata, source coverage, stale authority, missing and ambiguous provenance, metadata drift and preflight bounds. The checked-in example’s Privatclub pins are also validated as a plan shape offline.
