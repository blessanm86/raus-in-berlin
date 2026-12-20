#!/usr/bin/env bash
set -euo pipefail

# Start from an accepted HEAD with only the four runtime pin files edited.
scratch=$(mktemp -d)
base="$scratch/base"
git worktree add --detach "$base" HEAD
trap 'git worktree remove --force "$base" && rm -rf -- "$scratch"' EXIT
export NX_DAEMON=false NX_NO_CLOUD=true
build() {
  pnpm exec nx run @raus-in-berlin/event-collector:build --skip-nx-cache
}
build
node scripts/model-policy/requalify-node.mjs prepare
build
mapfile -t replays < <(jq -r '.rows[] | select(.active) | "tests/\(.slug)-generated-replay.test.ts"' \
  "$base"/apps/event-collector/src/generated-venues/*/catalog.json)
comparison="$base/scripts/model-policy"
bash "$comparison/capture-incumbent.sh" "$scratch/incumbent.ndjson" "${replays[@]}"
image=$(jq -er .image apps/event-collector/src/maintenance/hosted-transition-pins.json)
docker=(/usr/bin/docker --host unix:///var/run/docker.sock)
"${docker[@]}" image inspect "$image" >/dev/null 2>&1 || "${docker[@]}" pull --platform linux/amd64 "$image"
node --test scripts/collection/hosted-transition.test.mjs
VENUE_REPLAY_ROOT="$PWD" VENUE_REPLAY_CAPTURE="$scratch/successor.ndjson" \
  pnpm --filter @raus-in-berlin/event-collector exec vitest run \
  --config "$comparison/engine-comparison.vitest.mts" "${replays[@]}"
node scripts/model-policy/requalify-node.mjs finalize "$scratch/incumbent.ndjson" "$scratch/successor.ndjson"
