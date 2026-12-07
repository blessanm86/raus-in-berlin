#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "$0")"

channel_origin=raus-in-berlin-ble347-owner-email

channel() {
  local template
  template=$(<owner-email.yaml)
  printf '%s\n' "${template//__OWNER_EMAIL__/"$recipient"}"
}

assets() {
  local file template
  for file in heartbeat.yaml checks.yaml homepage.yaml dashboard.yaml; do
    template=$(<"$file")
    printf -- '---\n%s\n' "${template//__CHANNEL_ID__/"$channel_id"}"
  done
}

case "${1:---dry-run}" in
  --dry-run)
    recipient='"owner@example.com"'
    channel_id=11111111-1111-4111-8111-111111111111
    { channel; assets; } | dash0 -X apply -f - --dry-run
    ;;
  --apply)
    : "${DASH0_AUTH_TOKEN:?Set DASH0_AUTH_TOKEN from the Dash0 management token, not the ingest token}"
    if [[ ${DASH0_DATASET:-} != raus-in-berlin ]]; then
      echo 'Set DASH0_DATASET explicitly to raus-in-berlin.' >&2
      exit 1
    fi
    : "${DASH0_API_URL:?Set DASH0_API_URL to the Dash0 API endpoint, not the ingest endpoint}"
    if ! recipient=$(jq -nce 'env.DASH0_NOTIFICATION_EMAIL | strings | select(test("^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$"))'); then
      echo 'Set DASH0_NOTIFICATION_EMAIL to a valid notification address.' >&2
      exit 1
    fi
    # Apply by origin, then look up the server-assigned UUID required by direct bindings.
    channel | dash0 -X apply -f -
    channel_id=$(dash0 -X notification-channels get "$channel_origin" -o json |
      jq -er '.metadata.labels["dash0.com/id"] | select(test("^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$"))')
    # No --since, prune or delete. Only the explicit asset identifiers below are written.
    assets | dash0 -X apply -f -
    ;;
  *)
    echo 'Usage: bash ops/dash0/apply.sh [--dry-run|--apply]' >&2
    exit 2
    ;;
esac
