#!/usr/bin/env bash
# Starts the Hugo dev server for exampleSite and runs all tests.
# The whole log goes to stdout; the exit code is 0 only if every test passed.
#
#   ./run.sh            start (or reuse) hugo server on :1313, run all tests, leave the server running
#   ./run.sh --stop     stop the server again afterwards (only if this script started it)
#   PORT=1414 ./run.sh  other port
#
# Needs: hugo, node >= 18, curl. The browser smoke test also needs Playwright:
#   npm i -g playwright     (uses the installed Google Chrome, no browser download)
# Without it that test is reported as SKIPPED.

set -u
cd "$(dirname "$0")"
ROOT=$(pwd)
PORT=${PORT:-1313}
URL="http://localhost:$PORT"
STOP=0
[ "${1:-}" = "--stop" ] && STOP=1

LOG_DIR="$ROOT/tests/.tmp"
mkdir -p "$LOG_DIR"
HUGO_LOG="$LOG_DIR/hugo-server.log"
STARTED_PID=""
declare -a RESULTS=()
FAILED=0

ts() { date '+%H:%M:%S'; }
log() { echo "[$(ts)] $*"; }
result() { # name status
  RESULTS+=("$(printf '%-28s %s' "$1" "$2")")
  if [ "$2" = "FAIL" ]; then FAILED=$((FAILED + 1)); fi
  return 0
}
cleanup() {
  if [ -n "$STARTED_PID" ] && [ "$STOP" = 1 ]; then
    log "stopping hugo server (pid $STARTED_PID)"
    kill "$STARTED_PID" 2>/dev/null
  fi
}
trap cleanup EXIT

log "hugo-gpx-module test run in $ROOT"
log "git: $(git rev-parse --abbrev-ref HEAD 2>/dev/null) $(git rev-parse --short HEAD 2>/dev/null), $(git status --porcelain 2>/dev/null | wc -l | tr -d ' ') changed file(s)"
for tool in hugo node curl; do
  if ! command -v "$tool" >/dev/null 2>&1; then log "ERROR: $tool not found on PATH"; exit 1; fi
done
log "$(hugo version)"
log "node $(node --version)"

# ------------------------------------------------------------------ hugo server
echo
log "== hugo server (exampleSite, port $PORT)"
if curl -fs -o /dev/null "$URL/"; then
  log "a server already answers on $URL, reusing it"
else
  (cd exampleSite && exec hugo server --port "$PORT" --disableFastRender >"$HUGO_LOG" 2>&1) &
  STARTED_PID=$!
  log "started hugo server (pid $STARTED_PID), log: $HUGO_LOG"
  for _ in $(seq 1 60); do
    curl -fs -o /dev/null "$URL/" && break
    if ! kill -0 "$STARTED_PID" 2>/dev/null; then break; fi
    sleep 0.5
  done
  sed 's/^/    [hugo] /' "$HUGO_LOG"
fi
if curl -fs -o /dev/null "$URL/"; then
  result "hugo server" "ok"
else
  log "hugo server did not come up"
  result "hugo server" "FAIL"
fi

# ------------------------------------------------- pages served by the server
echo
log "== pages on $URL"
pages_ok=1
for entry in exampleSite/content/*; do
  name=$(basename "$entry" .md)
  case "$name" in
    _index) path="/" ;;
    *) [ -d "$entry" ] || [ "${entry%.md}" != "$entry" ] || continue; path="/$name/" ;;
  esac
  code=$(curl -s -o "$LOG_DIR/page.html" -w '%{http_code}' "$URL$path")
  maps=$(grep -o 'class="gpx-map"' "$LOG_DIR/page.html" 2>/dev/null | wc -l | tr -d ' ')
  if [ "$code" = 200 ]; then
    echo "  ok   $path ($maps map(s))"
  else
    echo "  FAIL $path HTTP $code"; pages_ok=0
  fi
done
if grep -qiE '(^|[^a-z])(error|warn)' "$HUGO_LOG" 2>/dev/null; then
  echo "  note hugo log contains warnings/errors:"
  grep -iE '(^|[^a-z])(error|warn)' "$HUGO_LOG" | sed 's/^/       /'
fi
if [ "$pages_ok" = 1 ]; then result "pages served" "ok"; else result "pages served" "FAIL"; fi

# ---------------------------------------------------------------- static checks
echo
log "== static checks (node tests/static-checks.mjs)"
if node tests/static-checks.mjs; then result "static checks" "ok"; else result "static checks" "FAIL"; fi

# -------------------------------------------------------------- browser smoke
echo
log "== browser smoke test (node tests/browser-smoke.mjs)"
# A globally installed Playwright (npm i -g playwright) is found via npm's global root
if [ -z "${PLAYWRIGHT_MODULE:-}" ] && command -v npm >/dev/null 2>&1; then
  groot=$(npm root -g 2>/dev/null)
  [ -d "$groot/playwright" ] && export PLAYWRIGHT_MODULE="$groot"
fi
# Playwright can use the installed Google Chrome instead of its own Chromium download
if [ -z "${CHROME_PATH:-}" ] && [ -x "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" ]; then
  export CHROME_PATH="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
fi
node tests/browser-smoke.mjs
rc=$?
case $rc in
  0) result "browser smoke test" "ok" ;;
  2) result "browser smoke test" "SKIPPED (no Playwright)" ;;
  *) result "browser smoke test" "FAIL" ;;
esac

# ---------------------------------------------------------------------- summary
echo
log "== summary"
for r in "${RESULTS[@]}"; do echo "  $r"; done
if [ -n "$STARTED_PID" ] && [ "$STOP" = 0 ]; then
  log "hugo server keeps running on $URL (pid $STARTED_PID); stop with: kill $STARTED_PID"
fi
if [ "$FAILED" -gt 0 ]; then log "RESULT: $FAILED FAILED"; exit 1; fi
log "RESULT: PASS"
