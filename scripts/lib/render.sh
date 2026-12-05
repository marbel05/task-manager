#!/usr/bin/env bash
# Thin helpers around the Render REST API (https://api.render.com/v1).
# The GitHub runner only calls this API; it never connects to a database and never uses SSH.
# Requires: RENDER_API_KEY, RENDER_OWNER_ID, curl, node.

RENDER_API="${RENDER_API_URL:-https://api.render.com/v1}"
RENDER_REGION="${RENDER_REGION:-frankfurt}"
RENDER_PLAN="${RENDER_PLAN:-free}"

render_api() {
  local method="$1" path="$2" body="${3:-}"
  local args=(--fail-with-body --silent --show-error --max-time 60 -X "$method"
    -H "Authorization: Bearer ${RENDER_API_KEY}" -H "Accept: application/json")
  if [[ -n "$body" ]]; then
    args+=(-H "Content-Type: application/json" -d "$body")
  fi
  curl "${args[@]}" "${RENDER_API}${path}"
}

# json_get '<js expression over j>' reads JSON from stdin and prints the value (or nothing).
json_get() {
  EXPR="$1" node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{let v;try{v=new Function('j','return '+process.env.EXPR)(JSON.parse(s))}catch{}process.stdout.write(v==null?'':String(v))})"
}

render_service_id() {
  local name="$1"
  render_api GET "/services?name=${name}&limit=20" | SVC="$name" json_get "j.find(x=>x.service&&x.service.name===process.env.SVC)?.service.id"
}

render_service_origin() {
  render_api GET "/services/$1" | json_get "j.serviceDetails&&j.serviceDetails.url"
}

# Secrets a NEW slot needs, as the JSON array Render expects. APP_VERSION is deliberately
# absent: the commit SHA is baked into the immutable image (Dockerfile build argument), so
# a deploy never has to change environment variables of an existing service.
render_env_json() {
  DATABASE_URL="$DATABASE_URL" ORIGIN_AUTH_TOKEN="$ORIGIN_AUTH_TOKEN" node -e "
    const e=process.env;
    process.stdout.write(JSON.stringify([
      {key:'DATABASE_URL',value:e.DATABASE_URL},
      {key:'ORIGIN_AUTH_TOKEN',value:e.ORIGIN_AUTH_TOKEN},
      {key:'NODE_ENV',value:'production'}]))"
}

# deploy_slot <service-name> <image>: create the slot if it does not exist (with its
# secrets), otherwise deploy the new image to it. Prints the slot's public origin.
# Every API failure aborts: errors must never be swallowed.
deploy_slot() {
  local name="$1" image="$2" id body response
  id="$(render_service_id "$name")" || { echo "Render lookup of $name failed" >&2; return 1; }
  if [[ -z "$id" ]]; then
    body="$(NAME="$name" IMAGE="$image" OWNER="$RENDER_OWNER_ID" REGION="$RENDER_REGION" PLAN="$RENDER_PLAN" ENVS="$(render_env_json)" node -e "
      const e=process.env;
      process.stdout.write(JSON.stringify({type:'web_service',name:e.NAME,ownerId:e.OWNER,
        image:{ownerId:e.OWNER,imagePath:e.IMAGE},envVars:JSON.parse(e.ENVS),
        serviceDetails:{runtime:'image',plan:e.PLAN,region:e.REGION,healthCheckPath:'/health'}}))")" || return 1
    response="$(render_api POST /services "$body")" || { echo "Render could not create $name" >&2; return 1; }
    id="$(printf '%s' "$response" | json_get "j.service&&j.service.id")"
    [[ -n "$id" ]] || { echo "Render returned no id for $name" >&2; return 1; }
  else
    render_api POST "/services/${id}/deploys" "$(IMG="$image" node -e "process.stdout.write(JSON.stringify({imageUrl:process.env.IMG}))")" >/dev/null \
      || { echo "Render could not start a deploy of $name" >&2; return 1; }
  fi
  SLOT_ID="$id"
  render_service_origin "$id"
}

check_health() {
  local response
  response="$(curl --fail --silent --show-error --max-time 15 "$1/health")" || return 1
  printf '%s' "$response" | json_get "j.status" | grep -qx ok
}

get_sha() {
  curl --fail --silent --show-error --max-time 15 "$1/version" | json_get "j.sha"
}

render_last_deploy_status() {
  render_api GET "/services/$1/deploys?limit=1" 2>/dev/null | json_get "j[0]&&j[0].deploy&&j[0].deploy.status"
}

# wait_for_release <origin> <expected-sha> [attempts] [delay]
# Render keeps the OLD instance serving while the new one starts, so a healthy /health
# proves nothing. Wait until /version reports exactly the release SHA, show progress, and
# stop early when Render itself reports that the deploy failed.
SLOT_ID=""
LAST_SEEN_SHA=""
LAST_DEPLOY_STATUS=""
wait_for_release() {
  local origin="$1" expected="$2" attempts="${3:-60}" delay="${4:-10}" i
  for i in $(seq 1 "$attempts"); do
    if check_health "$origin" 2>/dev/null; then
      LAST_SEEN_SHA="$(get_sha "$origin" 2>/dev/null || true)"
      if [[ "$LAST_SEEN_SHA" == "$expected" ]]; then return 0; fi
    fi
    LAST_DEPLOY_STATUS=""
    if [[ -n "$SLOT_ID" ]]; then LAST_DEPLOY_STATUS="$(render_last_deploy_status "$SLOT_ID" || true)"; fi
    echo "waiting ($i/$attempts): version='${LAST_SEEN_SHA}' render-deploy='${LAST_DEPLOY_STATUS}'" >&2
    case "$LAST_DEPLOY_STATUS" in
      build_failed|update_failed|pre_deploy_failed|canceled|deactivated) return 2 ;;
    esac
    sleep "$delay"
  done
  return 1
}
