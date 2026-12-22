#!/usr/bin/env bash
set -euo pipefail
umask 077
source tests/isolate.sh
root="$(mktemp -d /tmp/switchyard-drill-XXXXXX)"
export STATE_DIR="$root/state" SNAPSHOT_KEY_FILE="$root/key"
export PG_PORT=55569 CONSOLE_PORT=18130 SIGNED_PORT=18131 LAB_PORT=18132 SINK_PORT=18133
pilot_pid=""
stop_instance(){
 if [[ -n "$pilot_pid" ]]; then
  kill -TERM "$pilot_pid" 2>/dev/null || true
  wait "$pilot_pid" || true
  pilot_pid=""
 fi
}
finish_recovery_test(){
 stop_instance
 if [[ ! -f "$root/state/postgres/postmaster.pid" && ! -f "$root/restored/postgres/postmaster.pid" ]];then
  rm -rf -- "$root"
 fi
}
trap finish_recovery_test EXIT
run_stage(){
 node scripts/start.mjs &
 pilot_pid=$!
 for _ in $(seq 1 200);do
  if curl -fs "http://127.0.0.1:$CONSOLE_PORT/health" >/dev/null;then break;fi
  kill -0 "$pilot_pid" || exit 1
  sleep 0.25
 done
 curl -fsS "http://127.0.0.1:$CONSOLE_PORT/health" >/dev/null
 node tests/recovery.ts "$1"
 stop_instance
}
node -e "require('fs').writeFileSync(process.env.SNAPSHOT_KEY_FILE,require('crypto').randomBytes(32),{flag:'wx'})"
run_stage seed
node scripts/snapshot.ts save "$root/backup"
run_stage erase
cp "$root/backup" "$root/corrupt"
printf 'invalid' >>"$root/corrupt"
if node scripts/snapshot.ts restore "$root/corrupt" "$root/rejected" >/dev/null 2>&1;then exit 1;fi
test ! -d "$root/rejected"
echo 'PASS corrupt archive rejected before extraction'
start=$SECONDS
node scripts/snapshot.ts restore "$root/backup" "$root/restored"
export STATE_DIR="$root/restored"
run_stage check
echo "Recovery and verification took $((SECONDS - start)) seconds for two synthetic records."
