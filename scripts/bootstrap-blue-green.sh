#!/usr/bin/env bash
set -euo pipefail

: "${FLY_API_TOKEN:?Set FLY_API_TOKEN}"
: "${DATABASE_URL:?Set the environment-specific DATABASE_URL}"
: "${GHCR_IMAGE:?Set GHCR_IMAGE to an immutable image}"
: "${RELEASE_SHA:?Set RELEASE_SHA to the image commit SHA}"
: "${DEPLOY_ENV:?Set DEPLOY_ENV to staging or production}"
: "${CF_API_TOKEN:?Set CLOUDFLARE_API_TOKEN}"
: "${CF_ACCOUNT_ID:?Set CLOUDFLARE_ACCOUNT_ID}"
: "${ORIGIN_AUTH_TOKEN:?Set ORIGIN_AUTH_TOKEN}"
: "${GH_TOKEN:?Set GH_TOKEN with actions:write permission}"

case "$DEPLOY_ENV" in
  staging) VAR_NAME=STAGING_ACTIVE_COLOR ;;
  production) VAR_NAME=PROD_ACTIVE_COLOR ;;
  *) echo "DEPLOY_ENV must be staging or production" >&2; exit 2 ;;
esac

COLOR="${INITIAL_COLOR:-blue}"
if [[ "$COLOR" != blue && "$COLOR" != green ]]; then
  echo "INITIAL_COLOR must be blue or green" >&2
  exit 2
fi
APP="task-manager-${DEPLOY_ENV}-${COLOR}"
ORIGIN="https://${APP}.fly.dev"
WORKER="task-manager-${DEPLOY_ENV}-router"

export FLY_API_TOKEN
export CLOUDFLARE_API_TOKEN="$CF_API_TOKEN"
export CLOUDFLARE_ACCOUNT_ID="$CF_ACCOUNT_ID"

APPS="$(flyctl apps list --json)"
if ! printf '%s' "$APPS" | grep -Fq "$APP"; then
  flyctl apps create "$APP"
fi

flyctl secrets set --app "$APP" \
  DATABASE_URL="$DATABASE_URL" \
  APP_VERSION="$RELEASE_SHA" \
  ORIGIN_AUTH_TOKEN="$ORIGIN_AUTH_TOKEN" \
  NODE_ENV=production
flyctl deploy --app "$APP" --config deploy/fly/fly.toml --image "$GHCR_IMAGE" --remote-only

HEALTH="$(curl --fail --silent --show-error --retry 20 --retry-delay 5 --max-time 10 "$ORIGIN/health")"
printf '%s' "$HEALTH" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{if(JSON.parse(s).status!=='ok')process.exit(1)})"
ACTUAL_SHA="$(curl --fail --silent --show-error "$ORIGIN/version" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>process.stdout.write(JSON.parse(s).sha||''))")"
if [[ "$ACTUAL_SHA" != "$RELEASE_SHA" ]]; then
  echo "Initial slot SHA mismatch: expected $RELEASE_SHA, got $ACTUAL_SHA" >&2
  exit 1
fi

# Create the Worker first, then attach its secret; secret put requires an existing script.
npx --yes wrangler@4 deploy --config deploy/cloudflare/wrangler.toml \
  --name "$WORKER" --compatibility-date 2026-11-01 \
  --var "ACTIVE_ORIGIN:${ORIGIN}" --account-id "$CF_ACCOUNT_ID"
printf '%s' "$ORIGIN_AUTH_TOKEN" | npx --yes wrangler@4 secret put ORIGIN_AUTH_TOKEN \
  --name "$WORKER" --account-id "$CF_ACCOUNT_ID" --config deploy/cloudflare/wrangler.toml
gh variable set "$VAR_NAME" --env "$DEPLOY_ENV" --body "$COLOR"

echo "Bootstrapped ${DEPLOY_ENV} on ${COLOR} (${RELEASE_SHA}). Configure DNS/workers.dev for ${WORKER}."
