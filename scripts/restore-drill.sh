#!/usr/bin/env bash
# Backup/restore/rollback drill in two throwaway compose projects (IFORA-21).
#
#   IFORA_DRILL_API_IMAGE=<image> [IFORA_DRILL_OLD_IMAGE=<older image>] scripts/restore-drill.sh [--keep]
#
# 1. start unique ifora-drill-<run>-src project, populate it THROUGH THE API (bootstrap admin, users, groups)
# 2. scripts/backup.sh it
# 3. start unique ifora-drill-<run>-dst with only postgres + redis (empty database), scripts/restore.sh into it
# 4. start the API on the restored data and sign in as the admin and a seeded user
# 5. confirm a second restore into the now non-empty database is refused
# 6. with IFORA_DRILL_OLD_IMAGE (a release with an older migration head): follow the README rollback runbook on dst:
#    downgrade with the newer image, run the older image, sign in again
# Prints a timing and verification report. Touches only projects named ifora-drill-*: never the real stack, its
# ports or its volumes. IFORA_DRILL_API_IMAGE defaults to building this checkout. --keep leaves the stacks up.
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
COMPOSE_FILE="$REPO/docker/docker-compose.drill.yml"
# shellcheck source=scripts/restore-drill-guard.sh
. "$REPO/scripts/restore-drill-guard.sh"
RUN_ID="$(python3 -c 'import uuid; print(uuid.uuid4().hex[:16])')"
SRC="ifora-drill-$RUN_ID-src"; DST="ifora-drill-$RUN_ID-dst"
KEEP=0; [ "${1:-}" = "--keep" ] && KEEP=1
OLD_IMAGE="${IFORA_DRILL_OLD_IMAGE:-}"
USER_PASSWORD="Str0ngPassw0rd!x"; ADMIN_PASSWORD="Adm1nPassw0rd!xyz"; ADMIN_EMAIL="drill-admin@example.com"; N_USERS=25

say() { echo "drill: $*"; }
die() { echo "drill: $*" >&2; exit 1; }
now() { python3 -c 'import time; print(f"{time.time():.3f}")'; }
REPORT=()
timed() { # label command...
  local label="$1" t0 t1; shift; t0="$(now)"; "$@"; t1="$(now)"
  REPORT+=("$(printf '%-46s %7.1f s' "$label" "$(python3 -c "print($t1 - $t0)")")")
}

command -v docker >/dev/null || die "docker is required"
[ -f "$COMPOSE_FILE" ] || die "missing $COMPOSE_FILE"
for p in "$SRC" "$DST"; do
  label="label=com.docker.compose.project=$p"
  existing="$(docker ps -aq --filter "$label")" || die "unable to check scratch containers"
  [ -z "$existing" ] || die "scratch container collision"
  existing="$(docker volume ls -q --filter "$label")" || die "unable to check scratch volumes"
  [ -z "$existing" ] || die "scratch volume collision"
  existing="$(docker network ls -q --filter "$label")" || die "unable to check scratch networks"
  [ -z "$existing" ] || die "scratch network collision"
done
[ -z "${IFORA_DRILL_EVIDENCE_FILE:-}" ] || [ ! -e "$IFORA_DRILL_EVIDENCE_FILE" ] || die "evidence file exists"
WORK="$(mktemp -d)"; chmod 700 "$WORK"; ENVF="$WORK/drill.env"; BACKUPS="$WORK/backups"

# Compose interpolates exported shell variables before --env-file. Ignore only the
# generated fixture keys; keep Docker CLI context/config and the explicit image intact.
compose_scratch() {
  local project="$1" image="$2"; shift 2
  env -u POSTGRES_PASSWORD -u SECRET_KEY -u ADMIN_SECRET_KEY -u MFA_ENCRYPTION_KEY \
    -u OIDC_KEY_ENCRYPTION_KEY -u RECIPE_ENCRYPTION_KEY IFORA_DRILL_API_IMAGE="$image" \
    docker compose -p "$project" -f "$COMPOSE_FILE" --env-file "$ENVF" "$@"
}
SRC_ATTEMPTED=0; DST_ATTEMPTED=0
cleanup() {
  local rc=$? cleanup_failed=0
  if [ "$KEEP" = 1 ] && [ $rc -eq 0 ]; then
    say "--keep: scratch projects $SRC and $DST left running; private recovery env retained in $WORK"
    return
  fi
  local p
  for p in "$SRC" "$DST"; do
    if [[ "$p" == "$SRC" && "$SRC_ATTEMPTED" == 0 ]] || [[ "$p" == "$DST" && "$DST_ATTEMPTED" == 0 ]]; then
      continue
    fi
    if ! compose_scratch "$p" "$NEW_IMAGE" down -v --remove-orphans >/dev/null 2>&1; then
      cleanup_failed=1
    fi
  done
  if [ "$cleanup_failed" = 1 ]; then
    echo "drill: scratch cleanup incomplete; private env retained at $WORK for retry" >&2
    exit 1
  fi
  rm -rf "$WORK"
  [ $rc -eq 0 ] || echo "drill: FAILED (exit $rc); scratch stacks and secrets removed" >&2
  exit "$rc"
}
trap cleanup EXIT

# ---- image ------------------------------------------------------------------------------------------------------
if [ -z "${IFORA_DRILL_API_IMAGE:-}" ]; then
  IFORA_DRILL_API_IMAGE="ifora-drill-api:$RUN_ID"
  say "building $IFORA_DRILL_API_IMAGE from this checkout"
  timed "build backend image from checkout" docker build -q -f "$REPO/docker/backend/Dockerfile" -t "$IFORA_DRILL_API_IMAGE" "$REPO" >/dev/null
fi
NEW_IMAGE="$IFORA_DRILL_API_IMAGE"
IMAGE_ID="$(docker image inspect -f '{{.Id}}' "$NEW_IMAGE" 2>/dev/null)" || die "drill image not found locally"
SOURCE_COMMIT="${IFORA_DRILL_COMMIT:-$(git -C "$REPO" rev-parse HEAD 2>/dev/null || echo unverified)}"
[ -z "$OLD_IMAGE" ] || docker image inspect "$OLD_IMAGE" >/dev/null 2>&1 || die "image $OLD_IMAGE not found locally"

# ---- throwaway secrets (shared by both stacks, as a restored deployment would reuse docker/.env) -------------------
fernet() { docker run --rm --pull never --network none --entrypoint python "$NEW_IMAGE" -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"; }
( umask 077
  { echo "POSTGRES_PASSWORD=$(openssl rand -hex 24)"
    echo "SECRET_KEY=$(openssl rand -hex 32)"
    echo "ADMIN_SECRET_KEY=$(openssl rand -hex 32)"
    echo "MFA_ENCRYPTION_KEY=$(fernet)"
    echo "OIDC_KEY_ENCRYPTION_KEY=$(fernet)"
    echo "RECIPE_ENCRYPTION_KEY=$(fernet)"; } > "$ENVF" )
ADMIN_SECRET="$(grep '^ADMIN_SECRET_KEY=' "$ENVF" | cut -d= -f2)"

dc() { local p="$1"; shift; compose_scratch "$p" "${API_IMAGE:-$NEW_IMAGE}" "$@"; }
cid() {
  local project="$1" service="$2" selected
  [[ "$project" == "$SRC" || "$project" == "$DST" ]] || return 1
  selected="$(dc "$project" ps -q "$service")" || return 1
  drill_guard_id "$project" "$service" "$selected"
}
wait_healthy() { # project service
  local c n=120 s; c="$(cid "$1" "$2")" || die "invalid scratch service ID"
  while [ $n -gt 0 ]; do
    s="$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$c" 2>/dev/null || echo missing)"
    [ "$s" = healthy ] && return 0
    sleep 2; n=$((n - 1))
  done
  die "$1/$2 not healthy (last: $s). Try: docker logs $c"
}
start_api() { dc "$1" up -d "${@:2}" >/dev/null 2>&1; wait_healthy "$1" backend-api; } # project [compose up args]
downgrade_to() { docker exec "$1" alembic -c backend/alembic.ini downgrade "$2" >/dev/null 2>&1; }
env_api_old() { API_IMAGE="$OLD_IMAGE" "$@"; } # run a function with compose pointed at the older image
client() {
  local c
  c="$(cid "$1" backend-api)" || die "invalid scratch API ID"
  docker exec -i "$c" python - "${@:2}" < "$REPO/scripts/restore_drill_client.py"
}
counts() {
  local c
  c="$(cid "$1" postgres)" || return 1
  IFORA_PG_CONTAINER="$c" IFORA_PG_USER=ifora IFORA_PG_DB=ifora bash -c ". '$REPO/scripts/backup-lib.sh'; echo version=\$(alembic_version); table_counts"
}

# ---- 1. source stack, populated through the API ---------------------------------------------------------------
say "source stack ($SRC)"
SRC_ATTEMPTED=1
timed "source: start stack + run migrations" start_api "$SRC"
client "$SRC" bootstrap "$ADMIN_EMAIL" "$ADMIN_PASSWORD" "$ADMIN_SECRET"
timed "source: seed $N_USERS users + 3 groups via API" client "$SRC" seed "$ADMIN_EMAIL" "$ADMIN_PASSWORD" "$N_USERS" "$USER_PASSWORD"
BEFORE_MARKER="$(client "$SRC" marker "$ADMIN_EMAIL" "$ADMIN_PASSWORD" before)"
SRC_COUNTS="$(counts "$SRC")"; say "source: ${SRC_COUNTS//$'\n'/ }"

# ---- 2. backup --------------------------------------------------------------------------------------------------
SRC_PG="$(cid "$SRC" postgres)" || die "invalid scratch source Postgres ID"
timed "backup (scripts/backup.sh)" env IFORA_PG_CONTAINER="$SRC_PG" IFORA_PG_USER=ifora IFORA_PG_DB=ifora IFORA_BACKUP_DIR="$BACKUPS" "$REPO/scripts/backup.sh" >"$WORK/backup.out"
DUMP="$(ls "$BACKUPS"/ifora-*.dump)"; DUMP_BYTES="$(wc -c < "$DUMP" | tr -d ' ')"

AFTER_MARKER="$(client "$SRC" marker "$ADMIN_EMAIL" "$ADMIN_PASSWORD" after)"

# ---- 3. empty destination, restore ----------------------------------------------------------------------------------
say "destination stack ($DST): postgres and redis only, empty database"
DST_ATTEMPTED=1
dc "$DST" up -d postgres redis >/dev/null 2>&1; wait_healthy "$DST" postgres
RECOVERY_S0="$SECONDS"
RECOVERY_T0="$(now)"
DST_PG="$(cid "$DST" postgres)" || die "invalid scratch destination Postgres ID"
timed "restore (scripts/restore.sh)" env IFORA_PG_CONTAINER="$DST_PG" IFORA_PG_USER=ifora IFORA_PG_DB=ifora "$REPO/scripts/restore.sh" "$DUMP" >"$WORK/restore.out"
cat "$WORK/restore.out" | grep -E "matches|MISMATCH|restored" | sed 's/^/  /'

# ---- 4. application on the restored data ---------------------------------------------------------------------
timed "destination: start API on restored data" start_api "$DST" backend-api
client "$DST" login "$ADMIN_EMAIL" "$ADMIN_PASSWORD"
client "$DST" login "drill0@example.com" "$USER_PASSWORD"
client "$DST" ready
RECOVERY_T1="$(now)"
RECOVERY_S1="$SECONDS"
client "$DST" recover-markers "$ADMIN_EMAIL" "$ADMIN_PASSWORD" "$BEFORE_MARKER" "$AFTER_MARKER"
DST_COUNTS="$(counts "$DST")"
[ "$SRC_COUNTS" = "$DST_COUNTS" ] || die "counts differ after restore:$(printf '\n--- source\n%s\n--- destination\n%s' "$SRC_COUNTS" "$DST_COUNTS")"
say "destination counts equal the pre-backup source snapshot"

# ---- 5. refusal on a non-empty target ----------------------------------------------------------------------------
DST_PG="$(cid "$DST" postgres)" || die "invalid scratch destination Postgres ID"
if IFORA_PG_CONTAINER="$DST_PG" IFORA_PG_USER=ifora IFORA_PG_DB=ifora "$REPO/scripts/restore.sh" "$DUMP" >"$WORK/refuse.out" 2>&1; then die "second restore was NOT refused"; fi
grep -q "already has" "$WORK/refuse.out" || die "second restore failed for an unexpected reason: $(cat "$WORK/refuse.out")"
say "second restore into the non-empty database refused (as designed)"

# ---- 6. rollback to an older release (README runbook) ----------------------------------------------------------
if [ -n "$OLD_IMAGE" ]; then
  OLD_HEAD="$(docker run --rm --pull never --network none --entrypoint alembic "$OLD_IMAGE" -c backend/alembic.ini heads | awk '{print $1}')"
  API_C="$(cid "$DST" backend-api)" || die "invalid scratch API ID"
  CUR="$(docker exec "$API_C" alembic -c backend/alembic.ini current 2>/dev/null | awk 'NF{print $1; exit}')"
  say "rollback: database at $CUR, older image expects $OLD_HEAD"
  [ "$CUR" != "$OLD_HEAD" ] || say "note: both images share head $OLD_HEAD; nothing to downgrade"
  timed "rollback: downgrade with the newer image" downgrade_to "$API_C" "$OLD_HEAD"
  timed "rollback: start older image, wait healthy" env_api_old start_api "$DST" --no-deps --force-recreate backend-api
  client "$DST" login "drill0@example.com" "$USER_PASSWORD"
  API_C="$(cid "$DST" backend-api)" || die "invalid scratch API ID"
  AFTER="$(docker exec "$API_C" alembic -c backend/alembic.ini current 2>/dev/null | awk 'NF{print $1; exit}')"
  [ "$AFTER" = "$OLD_HEAD" ] || die "after rollback the database is at $AFTER, expected $OLD_HEAD"
  say "rollback ok: older image running at $AFTER and the seeded user still signs in"
fi

# ---- report ---------------------------------------------------------------------------------------------------------
echo
echo "== Restore drill report =="
echo "image (new): $NEW_IMAGE"; [ -z "$OLD_IMAGE" ] || echo "image (old): $OLD_IMAGE"
echo "dump: $DUMP_BYTES bytes; ${SRC_COUNTS//$'\n'/ }"
printf '%s\n' "${REPORT[@]}"
echo "verified: counts equal; admin + seeded user sign in on restored data; second restore refused${OLD_IMAGE:+; rollback to older release}"

# Sanitized numeric evidence; no credentials, identifiers, dump paths or marker contents.
EVIDENCE="$(python3 - "$RECOVERY_T0" "$RECOVERY_T1" "$BEFORE_MARKER" "$AFTER_MARKER" "$DST_COUNTS" "$DUMP_BYTES" "${OLD_IMAGE:+passed}" "$IMAGE_ID" "$SOURCE_COMMIT" "$RECOVERY_S0" "$RECOVERY_S1" <<'PY'
from datetime import datetime, timezone
import json
import sys
start, end, before, after, counts, dump_bytes, rollback, image_id, source_commit, shell_start, shell_end = sys.argv[1:]
elapsed = float(end) - float(start)
# Separate Python monotonic clocks can have different epochs; guard wall-time against shell elapsed.
if elapsed <= 0 or abs(elapsed - (int(shell_end) - int(shell_start))) > 2:
    raise SystemExit("recovery timer invalid or wall clock changed")
before = datetime.fromisoformat(json.loads(before)["created_at"])
after = datetime.fromisoformat(json.loads(after)["created_at"])
rpo = (after - before).total_seconds()
if rpo < 0:
    raise SystemExit("measurement clock moved backwards")
report = {
    "synthetic_only": True,
    "image_id": image_id,
    "source_commit_reported": source_commit,
    "recorded_at": datetime.now(timezone.utc).isoformat(),
    "observed_restore_to_ready_signin_seconds": round(elapsed, 3),
    "elapsed_clock": "wall_time_guarded_by_shell_seconds",
    "observed_recovered_write_gap_seconds": round(rpo, 3),
    "dump_bytes": int(dump_bytes),
    "verified_counts_and_revision": dict(line.split("=", 1) for line in counts.splitlines()),
    "rollback": rollback or "not_exercised",
}
print(json.dumps(report, sort_keys=True))
PY
)"
printf '%s\n' "$EVIDENCE"
if [ -n "${IFORA_DRILL_EVIDENCE_FILE:-}" ]; then
  (umask 077; set -o noclobber; printf '%s\n' "$EVIDENCE" > "$IFORA_DRILL_EVIDENCE_FILE")
fi
