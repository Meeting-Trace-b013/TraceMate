#!/bin/bash
# Run TraceMate on one Mac with one app window per participant.
# Run without arguments for help. Guide: docs/development/LOCAL_TESTING.md
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
PROFILES="$HOME/.tracemate-dev"
ELECTRON="$REPO/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron"
cd "$REPO"

if [ "$(uname -s)" != Darwin ]; then
  echo "This helper supports macOS only. See docs/development/LOCAL_TESTING.md." >&2
  exit 1
fi

usage() {
  cat <<'HELP'
Usage: ./scripts/dev/tm.sh <command>

  start     Start the backend, build the app, open leader and member windows
  open      Open both windows without rebuilding
  leader    Open only the leader window (real microphone)
  member    Open only the member window (fake microphone)
  member2   Open a second member window (fake microphone)
  backend   Start or update the backend (run after API or worker changes)
  build     Rebuild the desktop app (then close and reopen the windows)
  test      Run lint, format check, typecheck and unit tests
  status    Show containers and API health
  logs      Follow the API and worker logs (Ctrl+C to leave)
  stop      Stop the backend and keep its data
HELP
}

api_port() {
  local port=""
  [ -f infra/.env.quick ] && port="$(sed -n 's/^API_PORT=//p' infra/.env.quick)"
  echo "${port:-3227}"
}

need_docker() {
  docker info >/dev/null 2>&1 && return
  echo "Docker is not running. Open Docker Desktop, wait until it is ready, then try again." >&2
  exit 1
}

backend() { need_docker; npm run deploy:quick -- up; }

build() {
  npm run build:packages
  npm run build -w @tracemate/desktop
  ./node_modules/.bin/install-electron
}

# window <name> <extension port> [Electron flags]
window() {
  local name="$1" port="$2"; shift 2
  local profile="$PROFILES/$name"
  if [ ! -x "$ELECTRON" ] || [ ! -f apps/desktop/out/main/index.js ]; then
    echo "The desktop app is not built yet. Run: ./scripts/dev/tm.sh build" >&2
    exit 1
  fi
  mkdir -p -m 700 "$profile"
  nohup env -u ELECTRON_RUN_AS_NODE \
    TRACEMATE_API_URL="http://127.0.0.1:$(api_port)" \
    TRACEMATE_EXTENSION_PORT="$port" \
    "$ELECTRON" ./apps/desktop "--user-data-dir=$profile" "$@" \
    >"$profile/app.log" 2>&1 &
  echo "Opened $name (log: $profile/app.log)"
}

leader()  { window leader 47615; }
member()  { window member 47617 --use-fake-device-for-media-stream; }
member2() { window member2 47618 --use-fake-device-for-media-stream; }

case "${1:-help}" in
  start)   backend; build; leader; member ;;
  open)    leader; member ;;
  leader)  leader ;;
  member)  member ;;
  member2) member2 ;;
  backend) backend ;;
  build)   build ;;
  test)    npm run lint; npm run format:check; npm run typecheck; npm test ;;
  status)
    need_docker
    docker ps -a --filter name=tracemate-quick-dev --format 'table {{.Names}}\t{{.Status}}'
    curl -fsS "http://127.0.0.1:$(api_port)/api/v1/health" && echo || echo "API is not reachable."
    ;;
  logs)
    need_docker
    trap 'kill $(jobs -p) 2>/dev/null || true' EXIT
    docker logs -f --tail 30 tracemate-quick-dev-api-1 2>&1 | sed 's/^/[api] /' &
    docker logs -f --tail 30 tracemate-quick-dev-worker-1 2>&1 | sed 's/^/[worker] /' &
    wait
    ;;
  stop)    need_docker; npm run deploy:quick -- down ;;
  help|-h|--help) usage ;;
  *) usage >&2; exit 1 ;;
esac
