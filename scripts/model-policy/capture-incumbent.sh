#!/usr/bin/env bash
set -euo pipefail

# Run only from the accepted worktree. The candidate's Node cannot qualify a
# different host pin, and its Docker image cannot stand in for the incumbent.
root=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
capture=$1
shift
[[ $# -gt 0 && "$capture" = /* && ! -e "$capture" ]]
version=$(jq -er '.engines.node' "$root/package.json")
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
if [[ $(node -v) != "v$version" ]]; then
  tools=$(mktemp -d)
  trap 'rm -rf -- "$tools"' EXIT
  base="https://nodejs.org/dist/v$version"
  archive="node-v$version-linux-x64.tar.xz"
  (
    cd "$tools"
    curl --fail --silent --show-error --retry 2 "$base/$archive" -o "$archive"
    curl --fail --silent --show-error --retry 2 "$base/SHASUMS256.txt" |
      awk -v file="$archive" '$2 == file {print}' | sha256sum -c -
    tar -xJf "$archive" "${archive%.tar.xz}/bin/node"
  )
  export PATH="$tools/${archive%.tar.xz}/bin:$PATH"
fi
[[ $(node -v) == "v$version" ]]
image=$(jq -er --arg version "$version" 'select(.hostNode == $version and .isolateNode == $version) | .image' \
  "$root/apps/event-collector/src/maintenance/hosted-transition-pins.json")
[[ "$image" =~ ^docker.io/library/node@sha256:[0-9a-f]{64}$ ]]
docker=(/usr/bin/docker --host unix:///var/run/docker.sock)
"${docker[@]}" image inspect "$image" >/dev/null 2>&1 || "${docker[@]}" pull --platform linux/amd64 "$image"
export NX_DAEMON=false NX_NO_CLOUD=true
pnpm -C "$root" install --offline --frozen-lockfile
pnpm -C "$root" exec nx run @raus-in-berlin/event-collector:build --skip-nx-cache
# defaultRegistry rejects installations produced under another Node runtime.
(
  cd "$root"
  node --input-type=module -e 'import { registry } from "./scripts/model-policy/engine-comparison.mjs"; process.stdout.write(await registry("."))'
) > "$capture.registry"
VENUE_REPLAY_ROOT="$root" VENUE_REPLAY_CAPTURE="$capture" \
  pnpm -C "$root" --filter @raus-in-berlin/event-collector exec vitest run \
  --config "$root/scripts/model-policy/engine-comparison.vitest.mts" "$@"
