# Classification evaluation

Compare a proposed classification fallback with the collector’s current explicit rules, without calling a model. The runner consumes saved additions, so a decision model, chat model or reviewed programme cue can use the same scorer. It does not enable a collector fallback or choose a winner.

```sh
pnpm --filter @raus-in-berlin/event-collector build
node evals/classification/evaluate.mjs score
node evals/classification/evaluate.mjs inputs evals/classification/development.json > inputs.json
node evals/classification/evaluate.mjs score evals/classification/development.json candidate-a.json candidate-b.json
node --test evals/classification/evaluate.test.mjs
```

`inputs` exports event text, allowlisted source labels, existing rule tags and unresolved fields. Only send these inputs to the candidate. Do not send the full dataset, scorecards, source URLs or reference labels. Keep the evaluation prompt and settings versioned separately; reuse the same provided evidence and eligibility when comparing routes. If evaluating a pipeline with additional evidence, version and review a separate input dataset rather than silently adding context for one model.

## Dataset and review

The checked-in development set has 33 distinct title groups from the committed 28 November 2026 (09:19 Berlin) snapshot at `79b2a83540ce5da505f83cebffca2117d3140465`. It uses the owner-accepted AI-assisted development draft, matched to the frozen packet by event ID. It deliberately includes sparse listings and difficult boundaries; scores are not an estimate of overall programme accuracy. See the [pinned rubric](https://github.com/blessanm86/raus-in-berlin/blob/79b2a83540ce5da505f83cebffca2117d3140465/agent-research/benchmark/classification/dataset-notes.md) for how to label format and musical style separately.

Each case has `source` (what available official evidence supports) and `visible` (the subset supported by the exported model inputs). The coordinator annotated the visibility subset for development; it has not been independently reviewed. For example, live and electronica details for TOURING appear in frozen source fields outside the classifier's allowlist, and the Hip-hop clue for Shabjdeed & Al Nather comes from the public detail page only. Neither is a visible miss when a candidate abstains. A positive unsupported by visible inputs counts as a wrong addition on that reference, even if it happens to match the source reference.

For a promotion run, prepare a separate, access-controlled dataset with `schemaVersion: 1`, `split: "holdout"`, a `review` description and `cases` of the same shape. Have an independent reviewer label both references without looking at model outputs. Check for repeat tours and aliases across splits; within a dataset, the CLI rejects duplicate event IDs or title groups. Pin the rules and dataset for the entire comparison. Do not use the public development cases as holdout, or share holdout answers with candidate runners. D10 review of ambiguous boundaries, pilot errors and a stratified sample is still required. The [historical benchmark](https://github.com/blessanm86/raus-in-berlin/blob/79b2a83540ce5da505f83cebffca2117d3140465/agent-research/benchmark/classification/README.md) is a distinct evaluation, not the holdout for this suite.

## Saved candidate format

Copy the fingerprints from `inputs`. Provide one entry per case. This example shows the shape for a one-case dataset:

```json
{
  "schemaVersion": 1,
  "datasetSha256": "<dataset hash from inputs>",
  "rulesDigest": "<rules hash from inputs>",
  "name": "Candidate and variant",
  "run": {
    "kind": "model",
    "model": "exact/model-id",
    "provider": "actual-provider-route",
    "promptVersion": "prompt-v1",
    "settings": { "maxOutputTokens": 128 }
  },
  "predictions": {
    "event:example": {
      "status": "ok",
      "additions": { "eventTypes": [], "musicGenres": ["jazz_blues"] },
      "costUsd": 0.0001,
      "latencyMs": 120
    }
  }
}
```

- `ok`: The adapter returned a valid result. Record only new tags for unresolved fields; an empty array is an abstention for that field. The evaluator retains all rule tags. Validate grounding and record evidence in the adapter before normalizing the result; the scorer does not verify model quotes or provider receipts.
- `failed`: The request failed or its output was invalid. Omit `additions`. Use `null` for unverified cost or time, not zero. Unknown attempt cost prevents a total or cost-per-correct-tag claim.
- `skipped`: No request or decision for that case. Omit `additions`, use `costUsd: 0` and `latencyMs: null`. Keep skipped cases in recall denominators to see what the full policy actually covers.
- For rules or scoped venue cues, use `run: { "kind": "deterministic" }` and zero model cost. Review official programme cues before testing them; this suite provides no blanket venue-to-type mapping.

Compare correct and wrong additions, precision, recall, unsupported additions on unknowns, abstentions and failures by tag field, venue and input-gap slice. Inspect disagreement IDs during review. Compare actual cost, latency and cost per correct visible addition on the same dataset and rules fingerprints. Record the reason for any rule change or reference revision before rescoring. This command has no network transport or budget authority; any live adapter must be run separately under a verified development cap.
