#!/usr/bin/env bash
# Temporary BLE-641 proof adapted from BLE-639; this PR must not merge.
set -euo pipefail

repo=$(git rev-parse --show-toplevel)
proof="$repo/scripts/ci/ble-641"
[[ ${QUALIFICATION_HEAD:?} =~ ^[a-f0-9]{40}$ && $(git rev-parse HEAD) == "$QUALIFICATION_HEAD" ]]
[[ $(uname -m) == x86_64 && $(node --version) == v26.15.1 && $(pnpm --version) == 12.23.0 ]]
[[ -z $(git status --porcelain) ]]
out=$(mktemp -d "${1:?scratch parent required}/ble-641.XXXXXXXX")
other="$out/independent"
mkdir "$out"/{home,tools-tmp,guest-tmp,coverage-build,coverage-identity,coverage-direct,coverage-guest,coverage-missing}
offline=(sudo -n unshare --net -- setpriv --reuid "$(id -u)" --regid "$(id -g)" --init-groups
  env -i PATH="$PATH" HOME="$out/home" TMPDIR="$out/tools-tmp" CI=1 NX_DAEMON=false NX_NO_CLOUD=true
  QUALIFICATION_HEAD="$QUALIFICATION_HEAD")
docker=(env -i PATH=/usr/bin:/bin HOME=/nonexistent DOCKER_CONFIG=/nonexistent
  /usr/bin/docker --host unix:///var/run/docker.sock)

guest_owned=false
cleanup() {
  local status=$? leaked=
  set +e
  if "$guest_owned"; then
    leaked=$("${docker[@]}" ps -aq --filter label=ble-legacy-provider) || status=1
    if [[ -n $leaked ]]; then
      printf 'Legacy containers leaked: %s\n' "$leaked" >&2
      xargs -r "${docker[@]}" rm -f <<< "$leaked"
      status=1
    fi
  fi
  if [[ -d $other ]]; then git worktree remove --force "$other" || status=1; fi
  rm -rf -- "$out" || status=1
  exit "$status"
}
trap cleanup EXIT

git worktree add --detach "$other" "$QUALIFICATION_HEAD"
printf 'Preparing frozen public dependencies before the no-egress proof\n'
CI=1 pnpm install --frozen-lockfile
(cd "$other" && CI=1 pnpm install --frozen-lockfile)

"${offline[@]}" sh -ec 'test "$(awk "NR>2 {print \$1}" /proc/net/dev)" = lo:; test "$(wc -l </proc/net/route)" -le 1'
printf 'Offline proof: exact head %s, host UID %s\n' "$QUALIFICATION_HEAD" "$(id -u)"
"${offline[@]}" node apps/event-collector/generate-venue-index.mjs
"${offline[@]}" node_modules/.bin/tsc --build apps/event-collector/tsconfig.json
"${offline[@]}" env NODE_V8_COVERAGE="$out/coverage-build" node "$proof/bundle.mjs" "$repo" "$out/a" | tee "$out/bundle-a.log"
"${offline[@]}" node "$proof/bundle.mjs" "$other" "$out/b"
cmp "$out/a/venue.cjs" "$out/b/venue.cjs"
cmp "$out/a/receipt.json" "$out/b/receipt.json"
anchor=$(jq -er .receiptHash "$out/bundle-a.log")

sudo -n chown "$(id -u)" /var/run/docker.sock
test -z "$("${docker[@]}" ps -aq --filter label=ble-legacy-provider)"
guest_owned=true
# The unchanged generated adapters must be available for the registry identity control.
generated=$("${offline[@]}" node --input-type=module -e 'import {HOSTED_TRANSITION_IMAGE as image} from "./apps/event-collector/dist/maintenance/hosted-transition.js"; console.log(image)')
if ! "${docker[@]}" image inspect "$generated" >/dev/null 2>&1; then
  printf 'Preparing generated adapter prerequisite (separate from legacy pull)\n'
  time "${docker[@]}" pull --platform linux/amd64 "$generated"
fi
replay() {
  "${offline[@]}" env TMPDIR="$out/guest-tmp" NODE_V8_COVERAGE="$out/coverage-$1" \
    node "$proof/replay.mjs" "$1" "$repo" "$out/b" "$anchor" "$out/replay"
}
replay identity
replay direct

image=$("${offline[@]}" node --input-type=module -e 'import {HOSTED_LEGACY_REPLAY_IMAGE as image} from "./apps/event-collector/dist/maintenance/isolation.js"; console.log(image)')
if "${docker[@]}" image inspect "$image" >/dev/null 2>&1; then
  printf 'Image already present: warm-only evidence; no absent-image control or pull timed\n'
else
  replay missing
  printf 'First pull of absent image %s (Docker may reuse cached layers)\n' "$image"
  time "${docker[@]}" pull --platform linux/amd64 "$image"
fi
start=$(date --iso-8601=ns)
replay guest
"${docker[@]}" events --since "$start" --until "$(date --iso-8601=ns)" --filter type=container \
  --filter label=ble-legacy-provider --format '{{.Action}} {{.Actor.Attributes.name}}' | tee "$out/docker-events.log"
awk '
  $1 ~ /^(create|start|die|destroy)$/ { names[$2] = 1; events[$2, $1]++ }
  END {
    if (length(names) != 4) exit 1
    for (name in names)
      if (events[name,"create"] != 1 || events[name,"start"] != 1 ||
          events[name,"die"] != 1 || events[name,"destroy"] != 1) exit 1
  }
' "$out/docker-events.log"
test -z "$("${docker[@]}" ps -aq --filter label=ble-legacy-provider)"
rmdir "$out/guest-tmp"
version=$("${docker[@]}" run --rm --pull=never --network=none --platform=linux/amd64 \
  --entrypoint=/usr/local/bin/node "$image" --version)
test "$version" = v24.22.0
printf 'Isolated runtime %s; all four guest containers and their staging directories removed\n' "$version"
"${offline[@]}" node "$proof/controls.mjs" "$other" "$out/a" "$out/b" "$out/controls"
test -z "$(git status --porcelain)"
test -z "$(git -C "$other" status --porcelain)"
printf 'BLE-641 hosted proof passed\n'
