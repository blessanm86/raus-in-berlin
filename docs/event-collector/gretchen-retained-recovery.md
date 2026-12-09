# Reviewed Gretchen capture recovery

BLE-295 prepared the November 20 retained V2 response as a candidate for independent held-out replay in BLE-272. BLE-479 retired the one-off command. This record describes its reviewed selection and output; it does not grant approval for a new recovery. Current-manifest evidence export remains available through storage maintenance.

## Historical plan and bounds

Review one local invocation on the clean exact operator commit. Review the private `nov20-retained-recovery-plan-draft.json` byte SHA-256 and confirm that it pins the current manifest, historical manifest key/hash/size, sequence and checkpoint ID, run, provider, source, exact root URL, report SHA-256 and body SHA-256. The filename and historical pins alone grant no approval. If the current authority changes, stop and seek review of a newly pinned plan.

The reader can GET the current pointer twice, the two exact manifests and up to 16 unique selected report or pack objects. The 32 MiB aggregate transfer cap includes initial metadata and a full reservation for the final pointer check. The selected objects have a separate 64 MiB decoded cap. Up to 1,024 logical sidecar paths from the exact run directory can be inspected. This counts paths even if byte-identical sidecars share a pack or slice. Selection uses the native run directory because sidecar filenames are random and V2 manifests do not index URLs. A run with more than 1,024 retained sidecar paths stops before payload GETs. A synthetic 612-sidecar run qualifies the selection and limits offline. The exact November 20 inventory and transfer remain unknown. No other historical root is followed.

A successful result contains the exact response, original selected native sidecar and a receipt with the minimum report binding, selection counts and transfer. Intermediate materialization happens in owner-only scratch and is removed on ordinary success or failure. An externally interrupted invocation can leave scratch in the private parent. Remove that incomplete scratch locally under the evidence handling policy. A stopped invocation is final for its approval. There is no automatic retry, alternate archive traversal, remote write, source request, inference, collection or publication.

## Review the private output

Verify the receipt's reviewed pins, selection counts, GET accounting and original response and sidecar hashes. The operator requires the report's selected source/run to account for the same single logical request and capture and binds the original status, MIME, length and timestamp from exactly one matching native sidecar. A report with additional graph edges or a changed/expired authority is a stopped operation. The raw multi-provider report and sibling sidecars are excluded from the output.

Compare the response digest with the training and previous-good digests. An independent reviewer must freeze the expected accepted facts and approve replay qualification separately. Keep the recovered response and expected facts outside the selected-model repair prompt.
