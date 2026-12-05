#!/usr/bin/env bash
# Runs a data migration, seed, or concurrent index build INSIDE Fly.io as a one-off
# machine of the active slot. The GitHub runner only talks to the Fly API; it never
# receives DATABASE_URL and never opens a database connection. No SSH is used.
set -euo pipefail

: "${FLY_API_TOKEN:?Set FLY_API_TOKEN}"
: "${DEPLOY_ENV:?Set DEPLOY_ENV to staging or production}"
: "${OPERATION:?Set OPERATION to data-migrate, seed or indexes}"
: "${ACTIVE_COLOR:?Set ACTIVE_COLOR (blue or green) from the environment variable}"
: "${IMAGE:?Set IMAGE to an already published immutable image}"

case "$DEPLOY_ENV" in staging|production) ;; *) echo "Invalid DEPLOY_ENV" >&2; exit 2 ;; esac
case "$ACTIVE_COLOR" in blue|green) ;; *) echo "ACTIVE_COLOR must be blue or green" >&2; exit 2 ;; esac

SEED_FLAG=false
case "$OPERATION" in
  data-migrate) CMD=(node src/config/migrate-cli.js data) ;;
  seed) CMD=(node src/config/seed.js); SEED_FLAG=true ;;
  indexes) CMD=(node src/config/create-indexes.js) ;;
  *) echo "Unsupported operation: $OPERATION" >&2; exit 2 ;;
esac

APP="task-manager-${DEPLOY_ENV}-${ACTIVE_COLOR}"
NAME="dbop-${OPERATION}-$(date +%s)"
TIMEOUT="${OP_TIMEOUT_SECONDS:-7200}"

# The machine inherits the app's secrets (DATABASE_URL) inside Fly's network.
flyctl machine run "$IMAGE" "${CMD[@]}" \
  --app "$APP" --name "$NAME" --restart no \
  --env "SEED_DEMO_DATA=${SEED_FLAG}" --env "LOG_LEVEL=info"

ID="$(flyctl machine list --app "$APP" --json | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const m=JSON.parse(s).find(x=>x.name===process.argv[1]);process.stdout.write(m?m.id:'')})" "$NAME")"
[[ -n "$ID" ]] || { echo "Operation machine $NAME not found" >&2; exit 1; }

cleanup() { flyctl machine destroy "$ID" --app "$APP" --force >/dev/null 2>&1 || true; }
trap cleanup EXIT

deadline=$((SECONDS + TIMEOUT))
while (( SECONDS < deadline )); do
  STATE="$(flyctl machine status "$ID" --app "$APP" --json | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>process.stdout.write(JSON.parse(s).state||''))")"
  [[ "$STATE" == "stopped" || "$STATE" == "destroyed" ]] && break
  sleep 10
done
[[ "${STATE:-}" == "stopped" || "${STATE:-}" == "destroyed" ]] || { echo "Timed out waiting for $OPERATION" >&2; exit 1; }

flyctl logs --app "$APP" --machine "$ID" --no-tail || true
CODE="$(flyctl machine status "$ID" --app "$APP" --json | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const e=(JSON.parse(s).events||[]).find(x=>x.type==='exit');process.stdout.write(String(e&&e.request&&e.request.exit_event?e.request.exit_event.exit_code:'unknown'))})")"
echo "Operation $OPERATION exit code: $CODE"
[[ "$CODE" == "0" ]]
