#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

: "${RENDER_API_KEY:?Set RENDER_API_KEY}"
: "${DEPLOY_ENV:?Set DEPLOY_ENV to staging or production}"
: "${CF_ACCOUNT_ID:?Set CF_ACCOUNT_ID}"
: "${CF_API_TOKEN:?Set CF_API_TOKEN}"
: "${GH_TOKEN:?Set GH_TOKEN (fine-grained PAT with Variables read/write)}"

# shellcheck source=lib/render.sh
source scripts/lib/render.sh

case "$DEPLOY_ENV" in
  staging) VAR_NAME=STAGING_ACTIVE_COLOR ;;
  production) VAR_NAME=PROD_ACTIVE_COLOR ;;
  *) echo "DEPLOY_ENV must be staging or production" >&2; exit 2 ;;
esac

ACTIVE="$(gh variable get "$VAR_NAME" --env "$DEPLOY_ENV")"
if [[ "$ACTIVE" == "blue" ]]; then PREVIOUS=green; elif [[ "$ACTIVE" == "green" ]]; then PREVIOUS=blue; else
  echo "Invalid active color in GitHub Environment variable $VAR_NAME" >&2
  exit 2
fi

ACTIVE_ID="$(render_service_id "task-manager-${DEPLOY_ENV}-${ACTIVE}")"
PREVIOUS_ID="$(render_service_id "task-manager-${DEPLOY_ENV}-${PREVIOUS}")"
[[ -n "$ACTIVE_ID" && -n "$PREVIOUS_ID" ]] || { echo "Both slots must exist for a rollback" >&2; exit 1; }
ACTIVE_ORIGIN="$(render_service_origin "$ACTIVE_ID")"
PREVIOUS_ORIGIN="$(render_service_origin "$PREVIOUS_ID")"
WORKER="task-manager-${DEPLOY_ENV}-router"

# Never switch to a slot that is not responding successfully.
check_health "$PREVIOUS_ORIGIN" || { echo "Previous slot is unhealthy; rollback cancelled" >&2; exit 1; }
PREVIOUS_SHA="$(get_sha "$PREVIOUS_ORIGIN")"
if [[ -z "$PREVIOUS_SHA" ]]; then
  echo "Previous slot did not report a deployed SHA; rollback cancelled" >&2
  exit 1
fi

export CLOUDFLARE_API_TOKEN="$CF_API_TOKEN"
export CLOUDFLARE_ACCOUNT_ID="$CF_ACCOUNT_ID"
switch_worker() {
  npx --yes wrangler@4 deploy --config deploy/cloudflare/wrangler.toml \
    --name "$WORKER" --compatibility-date 2026-11-01 \
    --var "ACTIVE_ORIGIN:$1" --account-id "$CF_ACCOUNT_ID"
}

switch_worker "$PREVIOUS_ORIGIN"
if ! gh variable set "$VAR_NAME" --env "$DEPLOY_ENV" --body "$PREVIOUS"; then
  echo "Could not persist rollback color; restoring traffic to $ACTIVE_ORIGIN" >&2
  switch_worker "$ACTIVE_ORIGIN"
  exit 1
fi

echo "Rolled ${DEPLOY_ENV} traffic back to ${PREVIOUS} ($PREVIOUS_SHA)."
