#!/bin/bash
# OpenSubtitles Uploader - Deploy Script
#
# Production (the opensubtitles-uploader systemd unit is installed):
#   pull -> install -> build into dist.new -> swap into dist -> systemctl restart
#   -> health check -> roll back to the previous dist on failure.
#   systemd owns the server process; this script never starts or kills it itself.
#
# Without the unit (local machine): pull, install and build only.
# --dev: start the Vite dev server on port 5173 (not managed by systemd).
#
# Usage: ./deploy.sh [--force-install] [--skip-build] [--dev] [--clean]
#                    [--foreground] [--api-key KEY]

set -euo pipefail

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
CYAN='\033[0;36m'
NC='\033[0m' # No Color

# Configuration
SERVICE_NAME="opensubtitles-uploader"
PREVIEW_PORT=4173
DEV_PORT=5173
HEALTH_CHECK_TIMEOUT=30
HEALTH_CHECK_URL="http://127.0.0.1:${PREVIEW_PORT}/"
# Tracked files that `npm run build` regenerates (generate-changelog). The
# regenerated content is baked into the bundle; the working tree is restored
# afterwards so the checkout never drifts from origin/main.
BUILD_GENERATED_FILES=("CHANGELOG.md" "src/data/changelog.json")

# Parse command line arguments
FORCE_INSTALL=false
SKIP_BUILD=false
DEV_MODE=false
CLEAN_BUILD=false
BACKGROUND_MODE=true  # Only affects --dev
API_KEY=""

while [[ $# -gt 0 ]]; do
  case $1 in
    --force-install)
      FORCE_INSTALL=true
      shift
      ;;
    --skip-build)
      SKIP_BUILD=true
      shift
      ;;
    --dev)
      DEV_MODE=true
      shift
      ;;
    --clean)
      CLEAN_BUILD=true
      shift
      ;;
    --background|--bg)
      BACKGROUND_MODE=true
      shift
      ;;
    --foreground|--fg)
      BACKGROUND_MODE=false
      shift
      ;;
    --api-key)
      API_KEY="$2"
      shift 2
      ;;
    -h|--help)
      echo "Usage: $0 [OPTIONS]"
      echo "Options:"
      echo "  --force-install       Force reinstall all dependencies"
      echo "  --skip-build          Skip the build step (production: only restart + health check)"
      echo "  --dev                 Start development server (port $DEV_PORT) instead of production build"
      echo "  --clean               Clean Vite cache before building"
      echo "  --background, --bg    Run dev server in background (default, --dev only)"
      echo "  --foreground, --fg    Run dev server in foreground (--dev only)"
      echo "  --api-key KEY         Set OpenSubtitles API key for production builds"
      echo "  -h, --help            Show this help message"
      echo ""
      echo "Environment Variables:"
      echo "  OPENSUBTITLES_API_KEY  OpenSubtitles API key (alternative to --api-key)"
      echo ""
      echo "Production mode is used when the $SERVICE_NAME systemd unit is installed."
      echo "See docs/DEPLOYMENT.md."
      exit 0
      ;;
    *)
      echo -e "${RED}Unknown option: $1${NC}"
      echo "Usage: $0 [--force-install] [--skip-build] [--dev] [--clean] [--foreground] [--api-key KEY]"
      exit 1
      ;;
  esac
done

print_step() {
  echo -e "${CYAN}$1${NC}"
}

print_success() {
  echo -e "${GREEN}✅ $1${NC}"
}

print_warning() {
  echo -e "${YELLOW}⚠️  $1${NC}"
}

print_error() {
  echo -e "${RED}❌ $1${NC}"
}

command_exists() {
  command -v "$1" >/dev/null 2>&1
}

# True when the production systemd unit is installed on this machine
systemd_unit_installed() {
  command_exists systemctl &&
    systemctl list-unit-files "${SERVICE_NAME}.service" --no-legend 2>/dev/null |
      grep -q "^${SERVICE_NAME}\.service"
}

# Run a command as root (systemctl restart needs it)
as_root() {
  if [ "$(id -u)" -eq 0 ]; then
    "$@"
  else
    sudo "$@"
  fi
}

# Poll a URL until it answers 2xx/3xx or the timeout (seconds) runs out
wait_for_http_ok() {
  local url=$1
  local timeout=$2
  local count=0

  print_step "Health check: $url (up to ${timeout}s)..."
  while [ "$count" -lt "$timeout" ]; do
    if curl -sf -o /dev/null --max-time 2 "$url"; then
      print_success "Server answered after ${count}s"
      return 0
    fi
    sleep 1
    count=$((count + 1))
  done

  print_error "No healthy answer from $url within ${timeout}s"
  return 1
}

# Restore build-generated tracked files so `git status` stays clean
restore_generated_files() {
  git checkout -- "${BUILD_GENERATED_FILES[@]}" 2>/dev/null || true
}

# ---------------------------------------------------------------------------
# Dev-server helpers (--dev only; production is managed by systemd)
# ---------------------------------------------------------------------------

get_pid_by_port() {
  local port=$1
  lsof -ti:"$port" -sTCP:LISTEN 2>/dev/null | head -n1 || true
}

create_pid_file() {
  local pid=$1
  local port=$2
  local mode=$3

  echo "$pid" > ".server-${port}.pid"
  echo "mode=$mode" >> ".server-${port}.pid"
  echo "started=$(date)" >> ".server-${port}.pid"
}

# Stop one process: SIGTERM, wait, then SIGKILL. Touches nothing else.
stop_pid() {
  local pid=$1
  local timeout=$2
  local count=0

  [ -z "$pid" ] && return 0
  print_step "Stopping process $pid..."
  kill -TERM "$pid" 2>/dev/null || return 0
  while kill -0 "$pid" 2>/dev/null && [ "$count" -lt "$timeout" ]; do
    sleep 1
    count=$((count + 1))
  done
  if kill -0 "$pid" 2>/dev/null; then
    print_warning "Force killing process $pid"
    kill -9 "$pid" 2>/dev/null || true
  fi
}

# ---------------------------------------------------------------------------
# Production deploy via systemd
# ---------------------------------------------------------------------------

# Remove a half-finished build if the script dies mid-way
cleanup_partial_build() {
  rm -rf dist.new
}

systemd_deploy() {
  if [ "$SKIP_BUILD" = false ]; then
    print_step "🏗️  Building production version into dist.new (live site keeps serving dist)..."
    rm -rf dist.new
    trap cleanup_partial_build EXIT

    if ! npm run generate-changelog || ! npx vite build --outDir dist.new; then
      restore_generated_files
      print_error "Build failed - the running site was not touched"
      exit 1
    fi
    restore_generated_files

    if [ ! -f dist.new/index.html ]; then
      print_error "Build produced no dist.new/index.html - the running site was not touched"
      exit 1
    fi

    print_step "🔀 Swapping dist.new into dist..."
    rm -rf dist.old
    if [ -d dist ]; then
      mv dist dist.old
    fi
    mv dist.new dist
    trap - EXIT
    print_success "New build in place (previous build kept in dist.old)"
  elif [ ! -d dist ]; then
    print_error "--skip-build given but dist/ does not exist"
    exit 1
  fi

  print_step "🔄 Restarting ${SERVICE_NAME}..."
  as_root systemctl restart "$SERVICE_NAME"

  if wait_for_http_ok "$HEALTH_CHECK_URL" "$HEALTH_CHECK_TIMEOUT"; then
    print_success "🎉 Deployment completed successfully! Version $VERSION is live."
    return 0
  fi

  print_error "Health check failed after restart"
  as_root systemctl --no-pager status "$SERVICE_NAME" || true

  if [ "$SKIP_BUILD" = false ] && [ -d dist.old ]; then
    print_warning "Rolling back to the previous build..."
    rm -rf dist.failed
    mv dist dist.failed
    mv dist.old dist
    as_root systemctl restart "$SERVICE_NAME"
    if wait_for_http_ok "$HEALTH_CHECK_URL" "$HEALTH_CHECK_TIMEOUT"; then
      print_warning "Rolled back: previous build is serving again (failed build kept in dist.failed)"
    else
      print_error "Rollback did not come up either - check: journalctl -u $SERVICE_NAME -n 100"
    fi
  else
    print_error "No previous build to roll back to - check: journalctl -u $SERVICE_NAME -n 100"
  fi
  exit 1
}

# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"

print_step "🔍 Project root: $PROJECT_ROOT"
cd "$PROJECT_ROOT"

if [ ! -f "package.json" ]; then
  print_error "package.json not found in $PROJECT_ROOT. Project structure may be incorrect."
  exit 1
fi

for cmd in git node npm curl; do
  if ! command_exists "$cmd"; then
    print_error "$cmd is not installed"
    exit 1
  fi
done

USE_SYSTEMD=false
if [ "$DEV_MODE" = false ] && systemd_unit_installed; then
  USE_SYSTEMD=true
  print_step "🖥️  systemd unit ${SERVICE_NAME}.service found - production deploy"

  # Never let two deploys swap dist at the same time
  if command_exists flock; then
    exec 9>"/tmp/${SERVICE_NAME}-deploy.lock"
    if ! flock -n 9; then
      print_error "Another deploy is already running"
      exit 1
    fi
  fi
fi

print_step "🔄 Pulling latest changes from GitHub..."

BEFORE_COMMIT=$(git rev-parse HEAD 2>/dev/null || echo "unknown")
print_step "Current commit: $BEFORE_COMMIT"

# Get the latest commit from GitHub API to verify what we should expect
print_step "Checking latest commit from GitHub API..."
EXPECTED_COMMIT=$(curl -s "https://api.github.com/repos/opensubtitles/opensubtitles-uploader-pro/commits/main" | grep '"sha"' | head -1 | sed 's/.*"sha": "\([^"]*\)".*/\1/' | cut -c1-7 || true)
if [ -z "$EXPECTED_COMMIT" ]; then
  print_warning "Could not fetch latest commit from GitHub API, proceeding with git fetch..."
else
  print_step "Expected latest commit from GitHub: $EXPECTED_COMMIT"
fi

# Clear any stale remote refs, then force fetch everything
rm -rf .git/refs/remotes/origin
rm -f .git/FETCH_HEAD

if ! git fetch origin --force --prune --tags; then
  print_error "Failed to fetch from GitHub"
  exit 1
fi

# If we still don't have the expected commit, try a deeper fetch
if [ -n "$EXPECTED_COMMIT" ]; then
  CURRENT_REMOTE=$(git rev-parse origin/main 2>/dev/null | cut -c1-7 || echo "unknown")
  if [ "$CURRENT_REMOTE" != "$EXPECTED_COMMIT" ]; then
    print_warning "Remote commit mismatch. Expected: $EXPECTED_COMMIT, Got: $CURRENT_REMOTE"
    print_step "Performing deep fetch to get latest commits..."
    git fetch origin --unshallow --force || git fetch origin --depth=50 --force || true
  fi
fi

REMOTE_COMMIT=$(git rev-parse origin/main 2>/dev/null || echo "unknown")
print_step "Remote main commit: $REMOTE_COMMIT"

if [ -n "$EXPECTED_COMMIT" ]; then
  REMOTE_SHORT=$(echo "$REMOTE_COMMIT" | cut -c1-7)
  if [ "$REMOTE_SHORT" != "$EXPECTED_COMMIT" ]; then
    print_error "Still don't have expected commit. Expected: $EXPECTED_COMMIT, Have: $REMOTE_SHORT"
    print_error "This may indicate a network issue or repository synchronization problem."
    exit 1
  fi
  print_success "Confirmed we have the expected commit: $EXPECTED_COMMIT"
fi

print_step "Hard resetting to origin/main..."
if ! git reset --hard origin/main; then
  print_error "Failed to reset to origin/main"
  exit 1
fi
AFTER_COMMIT=$(git rev-parse HEAD 2>/dev/null || echo "unknown")
if [ "$BEFORE_COMMIT" != "$AFTER_COMMIT" ]; then
  print_success "Code updated: $BEFORE_COMMIT → $AFTER_COMMIT"
else
  print_success "Code already up to date: $AFTER_COMMIT"
fi

# Clean untracked files (ignored files such as .env, dist, node_modules stay)
print_step "Cleaning untracked files..."
git clean -fd

LOCAL_COMMIT=$(git rev-parse HEAD)
REMOTE_COMMIT=$(git rev-parse origin/main)
if [ "$LOCAL_COMMIT" != "$REMOTE_COMMIT" ]; then
  print_error "Sync verification failed: Local=$LOCAL_COMMIT, Remote=$REMOTE_COMMIT"
  exit 1
fi
print_success "Local and remote are in sync ($(echo "$LOCAL_COMMIT" | cut -c1-7))"

# Load environment variables from .env file if it exists
if [ -f ".env" ]; then
  print_step "📋 Loading environment variables from .env file..."
  set -a
  # shellcheck disable=SC1091
  source .env
  set +a

  # The build embeds OPENSUBTITLES_API_KEY; .env holds it as VITE_OPENSUBTITLES_API_KEY
  if [ -n "${VITE_OPENSUBTITLES_API_KEY:-}" ] && [ -z "${OPENSUBTITLES_API_KEY:-}" ]; then
    export OPENSUBTITLES_API_KEY="$VITE_OPENSUBTITLES_API_KEY"
  fi
else
  print_step "📋 No .env file found, using system environment variables"
fi

if [ -n "$API_KEY" ]; then
  export OPENSUBTITLES_API_KEY="$API_KEY"
fi

print_step "📦 Checking dependencies..."
STATE_FILE="node_modules/.install-state"
if [ "$FORCE_INSTALL" = true ] || [ ! -f "$STATE_FILE" ] ||
   [ package.json -nt "$STATE_FILE" ] || [ package-lock.json -nt "$STATE_FILE" ]; then
  print_step "📦 Installing dependencies..."
  if [ -f "package-lock.json" ]; then
    npm ci --silent
  else
    npm install --silent
  fi
  touch "$STATE_FILE"
  print_success "Dependencies installed"
else
  print_success "Dependencies are up to date"
fi

if [ "$CLEAN_BUILD" = true ]; then
  print_step "🧹 Cleaning Vite cache..."
  rm -rf node_modules/.vite
fi

VERSION=$(node -p "require('./package.json').version" 2>/dev/null || echo "unknown")

# Development mode: Vite dev server on DEV_PORT, not managed by systemd
if [ "$DEV_MODE" = true ]; then
  if ! command_exists lsof; then
    print_error "lsof is not installed (needed for --dev)"
    exit 1
  fi

  print_step "🏗️  Starting development server..."
  stop_pid "$(get_pid_by_port "$DEV_PORT")" 5
  rm -f ".server-${DEV_PORT}.pid"

  print_success "Development server will be available at http://localhost:$DEV_PORT with version $VERSION"

  if [ "$BACKGROUND_MODE" = true ]; then
    nohup npm run dev -- --host 0.0.0.0 --port "$DEV_PORT" > "server-${DEV_PORT}.log" 2>&1 &
    SERVER_PID=$!
    create_pid_file "$SERVER_PID" "$DEV_PORT" "development"
    print_success "Development server started in background (PID: $SERVER_PID)"
    echo "  Logs: tail -f server-${DEV_PORT}.log"
    echo "  Stop: kill \$(head -n1 .server-${DEV_PORT}.pid)"
    exit 0
  fi

  print_warning "Running in foreground mode - Press Ctrl+C to stop the server"
  exec npm run dev -- --host 0.0.0.0 --port "$DEV_PORT"
fi

export NODE_ENV=production
if [ -z "${OPENSUBTITLES_API_KEY:-}" ]; then
  print_warning "No OpenSubtitles API key configured - the build will have no API access"
  print_step "Set VITE_OPENSUBTITLES_API_KEY in .env, export OPENSUBTITLES_API_KEY, or pass --api-key"
fi

if [ "$USE_SYSTEMD" = true ]; then
  systemd_deploy
else
  # No systemd unit: build only. Starting/stopping a server is not this script's job.
  if [ "$SKIP_BUILD" = false ]; then
    print_step "🏗️  Building production version..."
    if ! npm run build; then
      restore_generated_files
      print_error "Build failed"
      exit 1
    fi
    restore_generated_files
    print_success "Build completed (version $VERSION)"
  fi
  print_warning "systemd unit ${SERVICE_NAME}.service not installed - no server was (re)started"
  print_step "Preview locally with: npm run preview -- --port $PREVIEW_PORT"
  print_step "Production setup: see docs/DEPLOYMENT.md"
fi

if [ -n "$(git status --porcelain)" ]; then
  print_warning "Working tree is not clean after deploy:"
  git status --short
fi
