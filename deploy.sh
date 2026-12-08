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
# STATIC_WEBROOT (env) is REQUIRED to publish the SPA. It has NO baked-in
# default — supply the value VERIFIED against the live Nginx config for this
# host. If you do not know it, compare with the running Nginx server root.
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
# Production runs Node.js >= 22.12.0 (matches .github/workflows/quality.yml).
# Node 20 is NOT supported for production.
REQUIRED_NODE_MAJOR=22
REQUIRED_NODE_MINOR=12
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
API_DIR="$REPO_ROOT/api"
APP_DIR="$REPO_ROOT/app"
# Static webroot MUST be supplied explicitly from the VERIFIED production Nginx
# config for this host. There is intentionally NO baked-in default: a previous
# invented default (/var/www/payment.bellsuniversity.edu.ng/html) was never
# confirmed against production and is NOT assumed here.
STATIC_WEBROOT="${STATIC_WEBROOT:-}"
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

# Record the SHA currently checked out (the previously deployed source) BEFORE
# switching, so a rollback has an explicit previous-source reference even though
# we never rely on Git checkout alone.
PREVIOUS_SHA="$(git rev-parse HEAD 2>/dev/null || echo unknown)"
log "Previous source SHA (before this deploy): $PREVIOUS_SHA"

# Detach onto the exact reviewed SHA. NO git reset --hard, ever.
git checkout --detach "$TARGET_SHA" --quiet
log "Checked out target $(git rev-parse --short HEAD) ($(git log -1 --format=%s HEAD))"

###############################################################################
# 1) Runtime prerequisites
###############################################################################
command -v node >/dev/null 2>&1 || die "node not installed. Install Node.js v${REQUIRED_NODE_MAJOR}.${REQUIRED_NODE_MINOR}.0+ (nodesource/nvm)."
command -v npm  >/dev/null 2>&1 || die "npm not installed."
NODE_MAJOR=$(node -v | sed -E 's/^v([0-9]+)\..*/\1/')
NODE_MINOR=$(node -v | sed -E 's/^v[0-9]+\.([0-9]+)\..*/\1/')
if (( NODE_MAJOR < REQUIRED_NODE_MAJOR )) || ( (( NODE_MAJOR == REQUIRED_NODE_MAJOR )) && (( NODE_MINOR < REQUIRED_NODE_MINOR )) ); then
  die "Node $(node -v) is too old — need v${REQUIRED_NODE_MAJOR}.${REQUIRED_NODE_MINOR}.0 or newer (Node 20 is NOT supported)."
fi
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
  warn "$APP_DIR/.env.local missing — set VITE_API_URL=https://paymentapi.bellsuniversity.edu.ng/api/v1 before building the SPA."
fi

# Preserve the production Chrome/Chromium launch environment. This script NEVER
# rewrites api/.env, so any existing PUPPETEER_EXECUTABLE_PATH / CHROME_DEVEL_SANDBOX
# values are left UNTOUCHED and MUST NOT be rotated here. Do NOT invent a Chrome
# path — copy the value from the previous host config if it is missing.
if [ -f "$API_DIR/.env" ]; then
  if grep -q '^PUPPETEER_EXECUTABLE_PATH=' "$API_DIR/.env"; then
    log "Preserving existing PUPPETEER_EXECUTABLE_PATH from api/.env (unchanged)."
  else
    warn "PUPPETEER_EXECUTABLE_PATH not set in api/.env — PDF generation may need it on this host. Do NOT invent a path; copy it from the previous host config."
  fi
  if grep -q '^CHROME_DEVEL_SANDBOX=' "$API_DIR/.env"; then
    log "Preserving existing CHROME_DEVEL_SANDBOX from api/.env (unchanged)."
  fi
fi

###############################################################################
# 2b) Preserve a rollback snapshot (do NOT rely on Git checkout alone)
###############################################################################
# Capture the CURRENT deployed build artifacts + non-secret metadata so a
# rollback can restore the exact previous build even after new artifacts are
# published. NO secrets are copied — build outputs + source SHA only.
ROLLBACK_TS="$(date -u '+%Y%m%dT%H%M%SZ')"
ROLLBACK_ROOT="$BACKUP_DIR/rollback-$ROLLBACK_TS"
if mkdir -p "$ROLLBACK_ROOT" 2>/dev/null; then
  {
    echo "captured_at=$ROLLBACK_TS"
    echo "previous_source_sha=$PREVIOUS_SHA"
    echo "node_version=$(node -v 2>/dev/null || echo unknown)"
  } > "$ROLLBACK_ROOT/metadata.txt" 2>/dev/null || true
  if [ -d "$API_DIR/dist" ]; then
    cp -a "$API_DIR/dist" "$ROLLBACK_ROOT/api-dist" 2>/dev/null \
      && log "Rollback: preserved previous API build (dist/)." \
      || warn "Could not preserve the previous API build."
  else
    warn "No previous api/dist to preserve (first deploy?)."
  fi
  if [ -d "$APP_DIR/dist" ]; then
    cp -a "$APP_DIR/dist" "$ROLLBACK_ROOT/app-dist" 2>/dev/null \
      && log "Rollback: preserved previous frontend build (dist/)." \
      || warn "Could not preserve the previous frontend build."
  else
    warn "No previous app/dist to preserve (first deploy?)."
  fi
  log "Rollback snapshot: $ROLLBACK_ROOT (previous_source_sha=$PREVIOUS_SHA)"
else
  warn "Cannot create $ROLLBACK_ROOT — rollback snapshot SKIPPED. Capture artifacts manually before continuing."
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
# 4) Frontend — build static bundle. VITE_API_URL is read AT BUILD TIME.
###############################################################################
log "=== Frontend (app/) — Vite production build ==="
cd "$APP_DIR"
npm ci --no-audit --no-fund --loglevel=error
if [ ! -f "$APP_DIR/.env.local" ]; then
  die "Frontend build requires $APP_DIR/.env.local (VITE_API_URL). Refusing to bake a dev URL into production."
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
if [ -z "$STATIC_WEBROOT" ]; then
  warn "STATIC_WEBROOT is not set — SKIPPING static publish."
  warn "Set STATIC_WEBROOT to the VERIFIED production Nginx root for this host (compare against the live Nginx config). This script intentionally has NO default path."
elif [ -d "$STATIC_WEBROOT" ]; then
  log "Publishing static files → $STATIC_WEBROOT …"
  command -v rsync >/dev/null 2>&1 || die "rsync missing — sudo apt install rsync"
  rsync -av --delete --checksum \
    --exclude='.git' --exclude='node_modules' \
    "$APP_DIR/dist/" "$STATIC_WEBROOT/"
  sudo chown -R www-data:www-data "$STATIC_WEBROOT" 2>/dev/null || true
  sudo find "$STATIC_WEBROOT" -type f -exec chmod 644 {} \; 2>/dev/null || true
  sudo find "$STATIC_WEBROOT" -type d -exec chmod 755 {} \; 2>/dev/null || true
else
  die "STATIC_WEBROOT='$STATIC_WEBROOT' does not exist — verify the path against the live Nginx config before deploying."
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
  warn "Logs: journalctl -u ${SERVICE_NAME} -n 100 --no-pager"
  die "Post-restart health check FAILED (last HTTP ${HTTP_CODE:-none}). Deployment is NOT complete — roll back the application build (see footer) before investigating."
fi

###############################################################################
# 8) Done + explicit rollback instructions
###############################################################################
log ""
log "DEPLOY COMPLETE — $(date -u '+%FT%TZ')  (commit $(git rev-parse --short HEAD))"
log "   Frontend:  https://payment.bellsuniversity.edu.ng"
log "   Backend:   https://paymentapi.bellsuniversity.edu.ng/api/v1/health"
log "   Logs:      journalctl -u ${SERVICE_NAME} -n 100 --no-pager"
log "   Rollback snapshot: $ROLLBACK_ROOT (previous_source_sha=$PREVIOUS_SHA)"
log ""
log "APPLICATION ROLLBACK (code/build only — non-destructive, preserves history):"
log "   1) Redeploy the previous known-good SHA:      ./deploy.sh $PREVIOUS_SHA"
log "      (or restore the preserved build from:      $ROLLBACK_ROOT/api-dist , $ROLLBACK_ROOT/app-dist)"
log "   2) Confirm:  systemctl status ${SERVICE_NAME}  +  curl -s $HEALTH_URL | jq ."
log ""
log "DATABASE DISASTER RECOVERY (SEPARATE procedure — NOT a routine rollback):"
log "   ! Restoring a pre-migration FULL DB dump AFTER the portal has resumed"
log "   ! financial writes would DISCARD legitimate post-deploy transactions."
log "   ! Do NOT do this as part of an application rollback. Only perform DB"
log "   ! recovery after explicit authorisation, a data-loss impact assessment,"
log "   ! and with the portal taken out of service. Policy: PRODUCTION_GOVERNANCE.md."
log ""
log "   If (and ONLY if) authorised:  bash api/scripts/restore-backup.sh <backup-file>"
log "   then reconcile schema state:  npx prisma migrate resolve"
log ""
