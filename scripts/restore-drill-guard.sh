# shellcheck shell=bash
# Validate a disposable Compose container before allowing any drill operation.
# No diagnostics print container configuration, credentials or paths.
drill_guard_id() {
  local project="$1" service="$2" id="$3"
  local meta seen_id seen_project seen_service running ports net net_meta mounts volume_meta
  [[ "$project" =~ ^ifora-drill-[0-9a-f]{16}-(src|dst)$ ]] || return 1
  case "$service" in postgres|redis|backend-api) ;; *) return 1 ;; esac
  [[ "$id" =~ ^[0-9a-f]{64}$ ]] || return 1
  meta="$(docker inspect -f '{{.Id}}|{{index .Config.Labels "com.docker.compose.project"}}|{{index .Config.Labels "com.docker.compose.service"}}|{{.State.Running}}|{{json .HostConfig.PortBindings}}|{{range .NetworkSettings.Networks}}{{.NetworkID}} {{end}}' "$id")" || return 1
  IFS='|' read -r seen_id seen_project seen_service running ports net <<< "$meta"
  [[ "$seen_id" == "$id" && "$seen_project" == "$project" && "$seen_service" == "$service" && "$running" == true ]] || return 1
  [[ "$ports" == "{}" || "$ports" == "null" ]] || return 1
  net="${net% }"
  [[ "$net" =~ ^[0-9a-f]{64}$ ]] || return 1
  net_meta="$(docker network inspect -f '{{.Id}}|{{.Internal}}|{{index .Labels "com.docker.compose.project"}}' "$net")" || return 1
  [[ "$net_meta" == "$net|true|$project" ]] || return 1
  if [[ "$service" == postgres ]]; then
    mounts="$(docker inspect -f '{{range .Mounts}}{{.Type}}:{{.Destination}}:{{.Name}};{{end}}' "$id")" || return 1
    [[ "$mounts" == "volume:/var/lib/postgresql/data:${project}_postgres_data;" ]] || return 1
    volume_meta="$(docker volume inspect -f '{{index .Labels "com.docker.compose.project"}}|{{index .Labels "com.docker.compose.volume"}}' "${project}_postgres_data")" || return 1
    [[ "$volume_meta" == "$project|postgres_data" ]] || return 1
  fi
  printf '%s\n' "$id"
}
