#!/usr/bin/env bash
# Pure fixture safety checks: the fake docker function never touches a daemon.
set -euo pipefail
# shellcheck source=scripts/restore-drill-guard.sh
. "$(cd "$(dirname "$0")/.." && pwd)/restore-drill-guard.sh"
project=ifora-drill-0123456789abcdef-src
id=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
fixture_net=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
scenario=good
docker() {
  case "$1 $2" in
    "inspect -f")
      if [[ "$3" == *Mounts* ]]; then
        [[ "$scenario" != wrong_volume ]] || { echo "bind:/var/lib/postgresql/data:other;"; return; }
        echo "volume:/var/lib/postgresql/data:${project}_postgres_data;"
      else
        [[ "$scenario" != wrong_project ]] || { echo "$id|other|postgres|true|{}|$fixture_net "; return; }
        [[ "$scenario" != published_port ]] || { echo "$id|$project|postgres|true|port|$fixture_net "; return; }
        echo "$id|$project|postgres|true|{}|$fixture_net "
      fi
      ;;
    "network inspect")
      [[ "$scenario" != external ]] || { echo "$fixture_net|false|$project"; return; }
      echo "$fixture_net|true|$project"
      ;;
    "volume inspect") echo "$project|postgres_data" ;;
    *) return 1 ;;
  esac
}
test "$(drill_guard_id "$project" postgres "$id")" = "$id"
for invalid in "" "a" "$id $id"; do
  if drill_guard_id "$project" postgres "$invalid"; then exit 1; fi
done
if drill_guard_id ifora postgres "$id"; then exit 1; fi
for scenario in wrong_project published_port external wrong_volume; do
  if drill_guard_id "$project" postgres "$id"; then exit 1; fi
done
printf 'PASS: owned private fixture accepted; empty/invalid/multiple/unrelated IDs, public network/port and wrong volume rejected\n'
