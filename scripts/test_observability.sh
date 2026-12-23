#!/usr/bin/env bash
# Real local QA: no host ports, no service/address defaults, no production volumes.
# Invoke with an explicitly built and reviewed local candidate image.
set -euo pipefail
repo="$(cd "$(dirname "$0")/.." && pwd)"
tag="${IFORA_OBSERVABILITY_API_IMAGE:?supply the reviewed local candidate image}"
tag="$(docker image inspect -f '{{.Id}}' "$tag")"
mode="${1:-true}"
[[ "$mode" = true || "$mode" = false ]]
dir="$(mktemp -d)"
uid="$(python3 -c 'import uuid; print(uuid.uuid4().hex[:16])')"
net="ifora39-qa-$uid"
label="ifora.qa.id=$uid"
db=""; cache=""; api=""; netid=""; envfile="$dir/qa-$uid.env"
cleanup() {
  local rc=$? cleanup_failed=0 cid
  for cid in "$api" "$cache" "$db"; do
    if [ -n "$cid" ] && ! docker rm -fv "$cid" >/dev/null 2>&1; then
      cleanup_failed=1
    fi
  done
  if [ -n "$netid" ] && ! docker network rm "$netid" >/dev/null 2>&1; then
    cleanup_failed=1
  fi
  if [ "$cleanup_failed" = 1 ]; then
    printf 'scratch cleanup incomplete; private fixture env retained at %s for retry
' "$dir" >&2
    exit 1
  fi
  rm -f "$envfile"
  rmdir "$dir"
  exit "$rc"
}
trap cleanup EXIT
existing="$(docker network ls -q --filter "name=^$net$")"
[ -z "$existing" ] || { echo "scratch network collision" >&2; exit 1; }
netid="$(docker network create --internal --label "$label" "$net")"
[[ "$netid" =~ ^[0-9a-f]{64}$ ]] || { echo "invalid scratch network ID" >&2; exit 1; }
[[ "$(docker network inspect -f '{{.Internal}}|{{index .Labels "ifora.qa.id"}}' "$netid")" == "true|$uid" ]] || {
  echo "scratch network ownership/isolation check failed" >&2
  exit 1
}
(umask 077; python3 - "$envfile" "$mode" <<'PY'
import os,secrets,base64,sys
from pathlib import Path
p=secrets.token_hex(24)
data={
"POSTGRES_PASSWORD":p, "DATABASE_URL":f"postgresql+psycopg2://ifora:{p}@db:5432/ifora",
"DATABASE_URL_ASYNC":f"postgresql+asyncpg://ifora:{p}@db:5432/ifora","REDIS_URL":"redis://cache:6379/0",
"SECRET_KEY":secrets.token_hex(32),"ADMIN_SECRET_KEY":secrets.token_hex(32),"METRICS_TOKEN":secrets.token_hex(24),
"ADMIN_MFA_REQUIRED":"false","SESSION_COOKIE_SECURE":"false","ENVIRONMENT":"development",
"PUBLIC_APP_URL":"http://localhost:3000","CORS_ORIGINS":'["http://localhost:3000"]',"OTEL_TRACING_ENABLED":sys.argv[2]}
for k in ("MFA_ENCRYPTION_KEY","OIDC_KEY_ENCRYPTION_KEY","RECIPE_ENCRYPTION_KEY"):
 data[k]=base64.urlsafe_b64encode(secrets.token_bytes(32)).decode()
Path(sys.argv[1]).write_text("".join(f"{k}={v}\n" for k,v in data.items()))
PY
chmod 600 "$envfile")
db="$(docker run -d --pull never --network "$netid" --network-alias db --label "$label" --env-file "$envfile" -e POSTGRES_USER=ifora -e POSTGRES_DB=ifora postgres:16-alpine@sha256:1fb72075a1de85a1d39de23c2da81baef1b71bf5c0b61a14cbbfdb072a6246d9)"
cache="$(docker run -d --pull never --network "$netid" --network-alias cache --label "$label" redis:7-alpine@sha256:c5d34a98396a4775e223c74e929162c35c5a2182901ba26b50ade939941ce14b)"
for i in $(seq 1 60); do docker exec "$db" pg_isready -U ifora >/dev/null 2>&1 && break; sleep 1; done
docker exec "$db" pg_isready -U ifora >/dev/null
api="$(docker run -d --pull never --network "$netid" --label "$label" --env-file "$envfile" "$tag")"
for i in $(seq 1 120); do
 if docker exec "$api" python -c "import urllib.request; urllib.request.urlopen('http://localhost:8000/health',timeout=2)" >/dev/null 2>&1; then break; fi
 sleep 1
done
docker exec "$api" python -c "import urllib.request; urllib.request.urlopen('http://localhost:8000/health',timeout=2)" >/dev/null
docker exec -i "$api" python - < "$repo/scripts/observability_smoke_client.py"
# Inspect only whether a credential-free local trace line exists; never emit raw logs.
docker logs "$api" 2>&1 | python3 -c 'import re,sys; data=sys.stdin.read(); lines=[line for line in data.splitlines() if "request.trace" in line and "/api/v1/login" in line]; enabled=sys.argv[1]=="true"; assert bool(lines)==enabled, ("server trace lines",len(lines)); assert not enabled or all(re.search(r"[0-9a-f]{32}",line) for line in lines); assert all(s not in x for x in lines for s in ("metric-synthetic@test.example","SyntheticOp$42strong!","Authorization","Bearer")); print("PASS server trace log",sys.argv[1],"login lines",len(lines),"credential sentinel absent")' "$mode"
# Stop only the uniquely owned Redis container; verify dependency state then restart it.
docker stop "$cache" >/dev/null
docker exec -i "$api" python - down < "$repo/scripts/observability_smoke_health.py"
docker start "$cache" >/dev/null
for i in $(seq 1 30); do docker exec "$cache" redis-cli ping | grep -q PONG && break; sleep 1; done
docker exec -i "$api" python - up < "$repo/scripts/observability_smoke_health.py"
