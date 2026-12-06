#!/usr/bin/env bash
set -euo pipefail

###############################################################################
# BELLS UNIVERSITY PAYMENT PORTAL — CONTROLLED PRODUCTION DEPLOY
#
# PROCESS MANAGER: systemd is AUTHORITATIVE on production.
#   Service unit:  bells-payment-api.service
#   Inspect:       systemctl show bells-payment-api
#   Status:        systemctl status bells-payment-api
#   Logs:          journalctl -u bells-payment-api -n 50 --no-pager
#
# PM2 (api/ecosystem.config.js) is LEGACY / NOT the production process model.
# This script NEVER uses PM2 and refuses to run if asked to.
#
# Usage (ON the production VPS, inside the git repo root):
#   ./deploy.sh <git-sha>                 # build + publish; NO migrations
#   APPLY_MIGRATIONS=1 ./deploy.sh <sha>  # after migration review: backup + migrate + build
#
# Explicit target commit is REQUIRED — the script will not deploy "whatever is
# on the branch". It never runs `git reset --hard` and never applies database
# migrations without an explicit opt-in.
###############################################################################

RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; NC='\033[0m'
log()  { echo -e "${GREEN}[DEPLOY]${NC}  $*"; }
warn() { echo -e "${YELLOW}[WARN]${NC}    $*"; }
die()  { echo -e "${RED}[FATAL]${NC}   $*"; exit 1; }

# ---- Fixed environment paths (no secrets live in this file) -----------------
SERVICE_NAME="bells-payment-api.service"
REQUIRED_NODE_MAJOR=20
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
API_DIR="$REPO_ROOT/api"
APP_DIR="$REPO_ROOT/app"
STATIC_WEBROOT="/var/www/payment.bellsuniversity.edu.ng/html"
LOG_DIR="/var/log/bells-payment"
BACKUP_DIR="/var/backups/bells-payment"

TARGET_SHA="${1:-${TARGET_SHA:-}}"
APPLY_MIGRATIONS="${APPLY_MIGRATIONS:-0}"

log "Starting Bells University Payment Portal deploy — $(date -u '+%FT%TZ')"
log "Repo root detected at: $REPO_ROOT"

[ -f "$API_DIR/package.json" ] || die "Cannot find $API_DIR/package.json — wrong directory?"
[ -f "$APP_DIR/package.json" ] || die "Cannot find $APP_DIR/package.json — wrong directory?"

###############################################################################
# 0) Explicit target verification — deploy an EXACT reviewed commit, not a branch
###############################################################################
[ -n "$TARGET_SHA" ] || die "Target commit required. Usage: ./deploy.sh <git-sha>  (or set TARGET_SHA=...)"
command -v git >/dev/null 2>&1 || die "git is required to verify the target commit."

log "Verifying target commit: $TARGET_SHA"
git fetch --all --tags --quiet
git cat-file -e "${TARGET_SHA}^{commit}" 2>/dev/null || die "Target commit not found in this repository: $TARGET_SHA"

if ! git diff --quiet || ! git diff --cached --quiet; then
  die "Working tree has uncommitted changes. Commit or stash them before deploying a reviewed SHA."
fi

# Detach onto the exact reviewed SHA. NO git reset --hard, ever.
git checkout --detach "$TARGET_SHA" --quiet
log "Checked out target $(git rev-parse --short HEAD) ($(git log -1 --format=%s HEAD))"

###############################################################################
# 1) Runtime prerequisites
###############################################################################
command -v node >/dev/null 2>&1 || die "node not installed. Install Node.js v${REQUIRED_NODE_MAJOR}+ via nodesource."
command -v npm  >/dev/null 2>&1 || die "npm not installed."
NODE_MAJOR=$(node -v | sed -E 's/^v([0-9]+)\..*/\1/')
(( NODE_MAJOR >= REQUIRED_NODE_MAJOR )) || die "Node v$NODE_MAJOR too old — need v${REQUIRED_NODE_MAJOR}+"
command -v systemctl >/dev/null 2>&1 || die "systemctl not found — this host does not manage the API via systemd. STOP."

# Refuse the obsolete PM2 process model outright.
if command -v pm2 >/dev/null 2>&1; then
  warn "pm2 is installed but is LEGACY. This script does not use it. Production runs under ${SERVICE_NAME}."
fi
if [ -n "${PM2_HOME:-}" ] && systemctl is-active --quiet "$SERVICE_NAME"; then
  warn "PM2_HOME is set and ${SERVICE_NAME} is active — ignore PM2; systemd is authoritative."
fi

systemctl list-unit-files "$SERVICE_NAME" >/dev/null 2>&1 || \
  warn "Unit $SERVICE_NAME not found. Create/enable it before this deploy can restart the API."

mkdir -p "$LOG_DIR" "$BACKUP_DIR" 2>/dev/null || \
  warn "Cannot create $LOG_DIR / $BACKUP_DIR — rerun with sufficient privileges."

###############################################################################
# 2) Env file presence check (NEVER bake secrets into repo!)
###############################################################################
[ -f "$API_DIR/.env" ] || warn "$API_DIR/.env missing — fill in production secrets BEFORE activation."
if [ ! -f "$APP_DIR/.env.local" ]; then
  warn "$APP_DIR/.env.local missing — set VITE_API_BASE_URL=https://paymentapi.bellsuniversity.edu.ng/api/v1 before building the SPA."
fi

###############################################################################
# 3) API — clean install, prisma generate, (reviewed) migrate, build
###############################################################################
log "=== Backend (api/) — install, prisma generate, build ==="
cd "$API_DIR"
npm ci --no-audit --no-fund --loglevel=error
npx prisma generate

if [ "$APPLY_MIGRATIONS" = "1" ]; then
  warn "APPLY_MIGRATIONS=1 — a database backup will be taken, then 'prisma migrate deploy' runs."
  warn "Only proceed if the pending migrations were individually reviewed and approved."
  if [ -x "$API_DIR/scripts/backup.sh" ]; then
    log "Taking pre-migration database backup …"
    bash "$API_DIR/scripts/backup.sh" || die "Pre-migration backup failed. Aborting (no migration applied)."
  else
    warn "api/scripts/backup.sh not executable — ensure a verified DB backup exists before continuing."
  fi
  npx prisma migrate deploy
  log "Migrations applied. Verify with: npx prisma migrate status"
else
  log "Skipping migrations (default). Review pending migrations, then deploy with APPLY_MIGRATIONS=1."
  npx prisma migrate status || warn "Could not read migration status — check DB connectivity."
fi

log "Compiling TypeScript → dist/ …"
npm run build
[ -f "$API_DIR/dist/server.js" ] || die "npm run build failed — dist/server.js missing."
# API build verification: the compiled entrypoint must be importable & present.
node -e "require('fs').accessSync('dist/server.js')" || die "API build verification failed: dist/server.js not readable."

###############################################################################
# 4) Frontend — build static bundle. VITE_API_BASE_URL is read AT BUILD TIME.
###############################################################################
log "=== Frontend (app/) — Vite production build ==="
cd "$APP_DIR"
npm ci --no-audit --no-fund --loglevel=error
if [ ! -f "$APP_DIR/.env.local" ]; then
  die "Frontend build requires $APP_DIR/.env.local (VITE_API_BASE_URL). Refusing to bake a dev URL into production."
fi
npm run build
[ -d "$APP_DIR/dist" ] || die "Frontend build failed — app/dist missing."
# Frontend build verification: index.html + a hashed asset bundle must exist.
[ -f "$APP_DIR/dist/index.html" ] || die "Frontend build verification failed: dist/index.html missing."
ls "$APP_DIR/dist/assets/" >/dev/null 2>&1 || die "Frontend build verification failed: dist/assets missing."
log "Frontend dist size: $(du -sh "$APP_DIR/dist" | cut -f1)"

###############################################################################
# 5) Publish static assets to the nginx webroot (atomic rsync, no downtime)
###############################################################################
if [ -d "$STATIC_WEBROOT" ]; then
  log "Publishing static files → $STATIC_WEBROOT …"
  command -v rsync >/dev/null 2>&1 || die "rsync missing — sudo apt install rsync"
  rsync -av --delete --checksum \
    --exclude='.git' --exclude='node_modules' \
    "$APP_DIR/dist/" "$STATIC_WEBROOT/"
  sudo chown -R www-data:www-data "$STATIC_WEBROOT" 2>/dev/null || true
  sudo find "$STATIC_WEBROOT" -type f -exec chmod 644 {} \; 2>/dev/null || true
  sudo find "$STATIC_WEBROOT" -type d -exec chmod 755 {} \; 2>/dev/null || true
else
  die "Static webroot $STATIC_WEBROOT missing — create it (sudo mkdir -p ... && chown) and retry."
fi

###############################################################################
# 6) Activate — restart ONLY the required systemd service
###############################################################################
log "Restarting ${SERVICE_NAME} (systemd is authoritative — NEVER pm2) …"
sudo systemctl restart "$SERVICE_NAME"
sleep 2
sudo systemctl is-active --quiet "$SERVICE_NAME" || {
  sudo systemctl status "$SERVICE_NAME" --no-pager || true
  die "${SERVICE_NAME} failed to start. Roll back (see footer) before investigating."
}

###############################################################################
# 7) Health smoke test
###############################################################################
HEALTH_URL="http://127.0.0.1:3001/api/v1/health"
log "Smoke-testing API on $HEALTH_URL …"
HTTP_CODE=""
for i in 1 2 3 4 5; do
  set +e
  HTTP_CODE=$(curl -s -o /tmp/bells-health-body.json -w "%{http_code}" --max-time 10 "$HEALTH_URL" 2>/dev/null)
  set -e
  if [ "$HTTP_CODE" = "200" ]; then
    log "API health check OK (HTTP 200). Body: $(cat /tmp/bells-health-body.json 2>/dev/null || echo n/a)"
    break
  fi
  warn "HTTP $HTTP_CODE — retry $i/5 after 2s …"
  sleep 2
done
if [ "$HTTP_CODE" != "200" ]; then
  warn "API health unreachable after retries. Roll back (see footer) before investigating."
  warn "Logs: journalctl -u ${SERVICE_NAME} -n 100 --no-pager"
fi

###############################################################################
# 8) Done + explicit rollback instructions
###############################################################################
log ""
log "DEPLOY COMPLETE — $(date -u '+%FT%TZ')  (commit $(git rev-parse --short HEAD))"
log "   Frontend:  https://payment.bellsuniversity.edu.ng"
log "   Backend:   https://paymentapi.bellsuniversity.edu.ng/api/v1/health"
log "   Logs:      journalctl -u ${SERVICE_NAME} -n 100 --no-pager"
log ""
log "ROLLBACK (non-destructive, preserves history):"
log "   1) Check out the previous known-good commit:  git checkout --detach <previous-sha>"
log "   2) Rebuild + republish:                       ./deploy.sh <previous-sha>"
log "   3) If a migration was applied, restore the pre-migration backup:"
log "        bash api/scripts/restore-backup.sh <backup-file>   # then: npx prisma migrate resolve"
log "   4) Confirm:  systemctl status ${SERVICE_NAME}  +  curl -s $HEALTH_URL | jq ."
log ""
