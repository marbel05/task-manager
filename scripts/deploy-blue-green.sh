#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

: "${RENDER_API_KEY:?Set RENDER_API_KEY in the protected GitHub Environment}"
: "${RENDER_OWNER_ID:?Set RENDER_OWNER_ID (usr-... or tea-...)}"
: "${DATABASE_URL:?Set the environment-specific DATABASE_URL}"
: "${GHCR_IMAGE:?Set GHCR_IMAGE to the immutable SHA image}"
: "${RELEASE_SHA:?Set RELEASE_SHA to the CI-tested commit SHA}"
: "${DEPLOY_ENV:?Set DEPLOY_ENV to staging or production}"
: "${CF_API_TOKEN:?Set CLOUDFLARE_API_TOKEN}"
: "${CF_ACCOUNT_ID:?Set CLOUDFLARE_ACCOUNT_ID}"
: "${ORIGIN_AUTH_TOKEN:?Set ORIGIN_AUTH_TOKEN}"
: "${GH_TOKEN:?Set GH_TOKEN (fine-grained PAT with Variables read/write)}"

# shellcheck source=lib/render.sh
source scripts/lib/render.sh

case "$DEPLOY_ENV" in
  staging)
    ACTIVE="${STAGING_ACTIVE_COLOR:-}"
    VAR_NAME="STAGING_ACTIVE_COLOR"
    ;;
  production)
    ACTIVE="${PROD_ACTIVE_COLOR:-}"
    VAR_NAME="PROD_ACTIVE_COLOR"
    ;;
  *)
    echo "DEPLOY_ENV must be staging or production" >&2
    exit 2
    ;;
esac

WORKER="task-manager-${DEPLOY_ENV}-router"
export CLOUDFLARE_API_TOKEN="$CF_API_TOKEN"
export CLOUDFLARE_ACCOUNT_ID="$CF_ACCOUNT_ID"

switch_worker() {
  npx --yes wrangler@4 deploy --config deploy/cloudflare/wrangler.toml \
    --name "$WORKER" --compatibility-date 2026-11-01 \
    --var "ACTIVE_ORIGIN:${1}"
}

if [[ -z "$ACTIVE" ]]; then
  # First release: no old slot exists, so bring up one slot before routing is enabled.
  COLOR="${INITIAL_COLOR:-blue}"
  if [[ "$COLOR" != blue && "$COLOR" != green ]]; then
    echo "INITIAL_COLOR must be blue or green" >&2
    exit 2
  fi
  ORIGIN="$(deploy_slot "task-manager-${DEPLOY_ENV}-${COLOR}" "$GHCR_IMAGE")"
  [[ -n "$ORIGIN" ]] || { echo "No origin returned for the initial slot" >&2; exit 1; }
  SLOT_ID="$(render_service_id "task-manager-${DEPLOY_ENV}-${COLOR}")"
  if ! wait_for_release "$ORIGIN" "$RELEASE_SHA"; then
    echo "Initial slot never reported $RELEASE_SHA (last seen: '${LAST_SEEN_SHA}', Render deploy status: '${LAST_DEPLOY_STATUS}')" >&2
    exit 1
  fi
  # Create the Worker first; its secret can only be attached to an existing script.
  switch_worker "$ORIGIN"
  printf '%s' "$ORIGIN_AUTH_TOKEN" | npx --yes wrangler@4 secret put ORIGIN_AUTH_TOKEN \
    --name "$WORKER" --config deploy/cloudflare/wrangler.toml
  gh variable set "$VAR_NAME" --env "$DEPLOY_ENV" --body "$COLOR"
  echo "Bootstrapped ${DEPLOY_ENV} on ${COLOR} (${RELEASE_SHA}) at ${ORIGIN}."
  exit 0
fi

if [[ "$ACTIVE" != "blue" && "$ACTIVE" != "green" ]]; then
  echo "${VAR_NAME} must be blue or green when already initialized" >&2
  exit 2
fi
if [[ "$ACTIVE" == "blue" ]]; then NEXT=green; else NEXT=blue; fi
ACTIVE_NAME="task-manager-${DEPLOY_ENV}-${ACTIVE}"
NEXT_NAME="task-manager-${DEPLOY_ENV}-${NEXT}"

ACTIVE_ID="$(render_service_id "$ACTIVE_NAME")"
[[ -n "$ACTIVE_ID" ]] || { echo "Active service $ACTIVE_NAME not found" >&2; exit 1; }
ACTIVE_ORIGIN="$(render_service_origin "$ACTIVE_ID")"

# Fail closed if the currently serving slot is not healthy. It must remain untouched.
check_health "$ACTIVE_ORIGIN" || { echo "Active slot $ACTIVE_NAME is unhealthy; refusing to deploy" >&2; exit 1; }

NEXT_ORIGIN="$(deploy_slot "$NEXT_NAME" "$GHCR_IMAGE")"
[[ -n "$NEXT_ORIGIN" ]] || { echo "No origin returned for $NEXT_NAME" >&2; exit 1; }
SLOT_ID="$(render_service_id "$NEXT_NAME")"

# The candidate gets no traffic: only the Worker's origin decides who is public.
# Free instances start slowly and the old instance keeps answering until the new one is
# live, so wait for the exact release SHA instead of just a healthy response.
if ! wait_for_release "$NEXT_ORIGIN" "$RELEASE_SHA"; then
  echo "Candidate $NEXT_NAME did not report $RELEASE_SHA (last seen: '${LAST_SEEN_SHA}', Render deploy status: '${LAST_DEPLOY_STATUS}'); traffic remains on $ACTIVE_NAME" >&2
  exit 1
fi

# Preserve the existing origin until all candidate checks have passed.
printf '%s' "$ORIGIN_AUTH_TOKEN" | npx --yes wrangler@4 secret put ORIGIN_AUTH_TOKEN \
  --name "$WORKER" --config deploy/cloudflare/wrangler.toml
switch_worker "$NEXT_ORIGIN"

# Persist the active slot only after Cloudflare has accepted the new Worker version.
if ! gh variable set "$VAR_NAME" --env "$DEPLOY_ENV" --body "$NEXT"; then
  echo "Could not persist active color; restoring traffic to $ACTIVE_NAME" >&2
  switch_worker "$ACTIVE_ORIGIN"
  exit 1
fi

echo "${DEPLOY_ENV} traffic switched to ${NEXT} ($RELEASE_SHA); previous slot ${ACTIVE_NAME} retained for rollback."
