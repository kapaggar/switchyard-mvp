#!/usr/bin/env bash
set -eu
source tests/isolate.sh
umask 077
export STATE_DIR="$(mktemp -d /tmp/switchyard-test-XXXXXX)"
export PG_PORT=55568 TEST_LOST_ACK=${TEST_LOST_ACK:-1} TEST_QUOTAS=${TEST_QUOTAS:-1}
export CONSOLE_PORT=18120 SIGNED_PORT=18121 LAB_PORT=18122 SINK_PORT=18123
if [[ "$*" == "node tests/restart.ts" ]]; then export WORKER_PAUSED=1; fi
pilot_pid=""
function cleanup_test_pilot(){
 if [[ -n "$pilot_pid" ]];then kill -TERM "$pilot_pid" 2>/dev/null || :;wait "$pilot_pid" || :;fi
 if [[ -f "$STATE_DIR/postgres/postmaster.pid" ]];then
  echo 'Isolated test cluster did not exit cleanly. Preserving its directory.' >&2
 else
  node --input-type=module -e 'import fs from "node:fs";fs.rmSync(process.env.STATE_DIR,{recursive:true,force:true})'
 fi
}
trap cleanup_test_pilot EXIT
node scripts/start.mjs &
pilot_pid=$!
for i in $(seq 1 160);do
 if curl -f -s "http://127.0.0.1:$CONSOLE_PORT/health" >/dev/null;then break;fi
 kill -0 "$pilot_pid" || exit 1
 sleep 0.25
done
curl -fsS "http://127.0.0.1:$CONSOLE_PORT/health" >/dev/null
"$@"
