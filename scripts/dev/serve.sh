#!/usr/bin/env bash
# Starts the built app on a throwaway database, next to any other copy, and waits until it answers.
#   npx vite build && bash scripts/dev/serve.sh /tmp/beris-try.db 3501     stop: kill $(cat /tmp/beris-try.db.pid)
set -euo pipefail
db=${1:?path of a throwaway database}; port=${2:-3501}
cd "$(dirname "$0")/../.."
[ -f "$db.pid" ] && kill "$(cat "$db.pid")" 2>/dev/null || true
BERIS_DB_PATH=$db PORT=$port HOST=127.0.0.1 LOCAL_AI_DISCOVERY=off nohup node server.ts --built >"$db.log" 2>&1 &
echo $! >"$db.pid"
for _ in $(seq 1 60); do curl -sf "127.0.0.1:$port/api/health" >/dev/null && { echo "up on $port"; exit 0; }; sleep .3; done
echo "did not start, see $db.log" >&2; exit 1
