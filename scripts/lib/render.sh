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

# Environment variables every slot needs, as the JSON array Render expects.
render_env_json() {
  DATABASE_URL="$DATABASE_URL" APP_VERSION="$RELEASE_SHA" ORIGIN_AUTH_TOKEN="$ORIGIN_AUTH_TOKEN" node -e "
    const e=process.env;
    process.stdout.write(JSON.stringify([
      {key:'DATABASE_URL',value:e.DATABASE_URL},
      {key:'APP_VERSION',value:e.APP_VERSION},
      {key:'ORIGIN_AUTH_TOKEN',value:e.ORIGIN_AUTH_TOKEN},
      {key:'NODE_ENV',value:'production'}]))"
}

# deploy_slot <service-name> <image>: create the slot if needed, otherwise update its
# environment and deploy the image. Prints the slot's public origin on stdout.
deploy_slot() {
  local name="$1" image="$2" id body
  id="$(render_service_id "$name")"
  if [[ -z "$id" ]]; then
    body="$(NAME="$name" IMAGE="$image" OWNER="$RENDER_OWNER_ID" REGION="$RENDER_REGION" PLAN="$RENDER_PLAN" ENVS="$(render_env_json)" node -e "
      const e=process.env;
      process.stdout.write(JSON.stringify({type:'web_service',name:e.NAME,ownerId:e.OWNER,
        image:{ownerId:e.OWNER,imagePath:e.IMAGE},envVars:JSON.parse(e.ENVS),
        serviceDetails:{runtime:'image',plan:e.PLAN,region:e.REGION,healthCheckPath:'/health'}}))")"
    id="$(render_api POST /services "$body" | json_get "j.service&&j.service.id")"
    [[ -n "$id" ]] || { echo "Could not create Render service $name" >&2; return 1; }
  else
    local pair key value
    while IFS= read -r pair; do
      key="${pair%%=*}"; value="${pair#*=}"
      render_api PUT "/services/${id}/env-vars/${key}" "$(VAL="$value" node -e "process.stdout.write(JSON.stringify({value:process.env.VAL}))")" >/dev/null
    done < <(ENVS="$(render_env_json)" node -e "for(const v of JSON.parse(process.env.ENVS))process.stdout.write(v.key+'='+v.value+'\n')")
    render_api POST "/services/${id}/deploys" "$(IMG="$image" node -e "process.stdout.write(JSON.stringify({imageUrl:process.env.IMG}))")" >/dev/null
  fi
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

# wait_for_release <origin> <expected-sha> [attempts] [delay]
# Render keeps the OLD instance serving while the new one starts, so a healthy /health
# proves nothing. Wait until /version reports exactly the release SHA.
LAST_SEEN_SHA=""
wait_for_release() {
  local origin="$1" expected="$2" attempts="${3:-60}" delay="${4:-10}" i
  for i in $(seq 1 "$attempts"); do
    if check_health "$origin" 2>/dev/null; then
      LAST_SEEN_SHA="$(get_sha "$origin" 2>/dev/null || true)"
      if [[ "$LAST_SEEN_SHA" == "$expected" ]]; then return 0; fi
    fi
    sleep "$delay"
  done
  return 1
}
