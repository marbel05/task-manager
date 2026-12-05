#!/usr/bin/env bash
set -euo pipefail

: "${FLY_API_TOKEN:?Set FLY_API_TOKEN in the protected GitHub Environment}"
: "${DATABASE_URL:?Set the environment-specific DATABASE_URL}"
: "${GHCR_IMAGE:?Set GHCR_IMAGE to the immutable SHA image}"
: "${RELEASE_SHA:?Set RELEASE_SHA to the CI-tested commit SHA}"
: "${DEPLOY_ENV:?Set DEPLOY_ENV to staging or production}"
: "${CF_API_TOKEN:?Set CLOUDFLARE_API_TOKEN}"
: "${CF_ACCOUNT_ID:?Set CLOUDFLARE_ACCOUNT_ID}"
: "${ORIGIN_AUTH_TOKEN:?Set ORIGIN_AUTH_TOKEN}"
: "${GH_TOKEN:?Set GH_TOKEN with actions:write permission}"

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

if [[ -z "$ACTIVE" ]]; then
  # First release: no old slot exists yet, so bootstrap one slot before enabling routing.
  export INITIAL_COLOR="${INITIAL_COLOR:-blue}"
  echo "No active color is configured; bootstrapping the first ${DEPLOY_ENV} slot (${INITIAL_COLOR})."
  exec bash scripts/bootstrap-blue-green.sh
fi

if [[ "$ACTIVE" != "blue" && "$ACTIVE" != "green" ]]; then
  echo "${VAR_NAME} must be blue or green when already initialized" >&2
  exit 2
fi

if [[ "$ACTIVE" == "blue" ]]; then NEXT=green; else NEXT=blue; fi
ACTIVE_APP="task-manager-${DEPLOY_ENV}-${ACTIVE}"
NEXT_APP="task-manager-${DEPLOY_ENV}-${NEXT}"
ACTIVE_ORIGIN="https://${ACTIVE_APP}.fly.dev"
NEXT_ORIGIN="https://${NEXT_APP}.fly.dev"
WORKER="task-manager-${DEPLOY_ENV}-router"

export FLY_API_TOKEN
export CLOUDFLARE_API_TOKEN="$CF_API_TOKEN"
export CLOUDFLARE_ACCOUNT_ID="$CF_ACCOUNT_ID"

check_health() {
  local origin="$1"
  local response
  response="$(curl --fail --silent --show-error --max-time 10 "$origin/health")"
  printf '%s' "$response" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const v=JSON.parse(s);if(v.status!=='ok')process.exit(1)})"
}

switch_worker() {
  local origin="$1"
  npx --yes wrangler@4 deploy --config deploy/cloudflare/wrangler.toml \
    --name "$WORKER" \
    --compatibility-date 2026-11-01 \
    --var "ACTIVE_ORIGIN:${origin}" \
    --account-id "$CF_ACCOUNT_ID"
}

# Fail closed if the currently serving slot is not healthy. It must remain untouched.
check_health "$ACTIVE_ORIGIN"

APPS="$(flyctl apps list --json)"
if ! printf '%s' "$APPS" | grep -Fq "$NEXT_APP"; then
  flyctl apps create "$NEXT_APP"
fi

flyctl secrets set --app "$NEXT_APP" \
  DATABASE_URL="$DATABASE_URL" \
  APP_VERSION="$RELEASE_SHA" \
  ORIGIN_AUTH_TOKEN="$ORIGIN_AUTH_TOKEN" \
  NODE_ENV=production

flyctl deploy --app "$NEXT_APP" --config deploy/fly/fly.toml --image "$GHCR_IMAGE" --remote-only

# Candidate remains isolated while readiness and exact image revision are checked.
ready=false
for attempt in $(seq 1 40); do
  if check_health "$NEXT_ORIGIN" 2>/dev/null; then
    ready=true
    break
  fi
  sleep 5
done
if [[ "$ready" != true ]]; then
  echo "Candidate $NEXT_APP did not become healthy; traffic remains on $ACTIVE_APP" >&2
  exit 1
fi

ACTUAL_SHA="$(curl --fail --silent --show-error --max-time 10 "$NEXT_ORIGIN/version" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>process.stdout.write(JSON.parse(s).sha||''))")"
if [[ "$ACTUAL_SHA" != "$RELEASE_SHA" ]]; then
  echo "Candidate version mismatch: expected $RELEASE_SHA, received $ACTUAL_SHA; traffic unchanged" >&2
  exit 1
fi

# Preserve the existing origin until all candidate checks have passed.
printf '%s' "$ORIGIN_AUTH_TOKEN" | npx --yes wrangler@4 secret put ORIGIN_AUTH_TOKEN \
  --name "$WORKER" --account-id "$CF_ACCOUNT_ID" --config deploy/cloudflare/wrangler.toml
switch_worker "$NEXT_ORIGIN"

# Persist the active slot only after Cloudflare has accepted the new Worker version.
if ! gh variable set "$VAR_NAME" --env "$DEPLOY_ENV" --body "$NEXT"; then
  echo "Could not persist active color; restoring traffic to $ACTIVE_APP" >&2
  switch_worker "$ACTIVE_ORIGIN"
  exit 1
fi

echo "${DEPLOY_ENV} traffic switched to ${NEXT} ($RELEASE_SHA); previous slot ${ACTIVE_APP} retained for rollback."
