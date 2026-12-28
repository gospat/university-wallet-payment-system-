#!/usr/bin/env bash
# =============================================================================
# Isolated release validation — HISTORICAL BASELINE DATABASE PROVISIONING
# =============================================================================
# `prisma migrate deploy` CANNOT initialize an empty database for this
# repository: migration 0000_init_baseline contains NO DDL (it only records that
# the database pre-existed Prisma Migrate). Provisioning therefore follows the
# previously validated historical sequence:
#
#   1. Obtain the EXACT historical baseline schema from the repository's
#      recorded revision (git show <BASELINE_REF>:api/prisma/schema.prisma).
#   2. Generate the baseline DDL from that datamodel (prisma migrate diff).
#   3. Apply the baseline DDL to a FRESH disposable schema.
#   4. Verify schema equivalence (no drift) against the baseline datamodel.
#   5. Resolve the historical baseline migrations (0000, 0001) as applied.
#   6. Apply the remaining authoritative migrations (prisma migrate deploy).
#   7. Verify every expected migration record + the canonical reference data.
#
# NO db push. NO --accept-data-loss. NO unverified migration resolution.
#
# Only synthetic, disposable targets are permitted. This script never inspects
# or mutates a production endpoint; the caller supplies the disposable DSN.
# =============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="${REPO_ROOT:-$(cd "${SCRIPT_DIR}/../.." && pwd)}"
API_DIR="${API_DIR:-${REPO_ROOT}/api}"

# The repository's recorded baseline revision (schema.prisma with the 25
# pre-migrate models). Overridable for reproducibility audits.
BASELINE_REF="${BASELINE_REF:-89e2cdd5d4ee264b15805cc823d2675a3625d869}"

: "${TARGET_DATABASE_URL:?TARGET_DATABASE_URL (disposable Prisma MySQL DSN) is required}"

# --- Hard safety: never operate on a production-looking target ---------------
case "${TARGET_DATABASE_URL}" in
  *production*|*prod_*|*_prod*)
    echo "[provision] REFUSING: TARGET_DATABASE_URL looks like a production target." >&2
    exit 2
    ;;
esac

WORK_DIR="$(mktemp -d)"
trap 'rm -rf "${WORK_DIR}"' EXIT

BASELINE_PRISMA="${WORK_DIR}/baseline.prisma"
BASELINE_SQL="${WORK_DIR}/baseline.sql"

PRISMA_BIN="${API_DIR}/node_modules/prisma/build/index.js"

echo "[provision] repo_root=${REPO_ROOT}"
echo "[provision] baseline_ref=${BASELINE_REF}"

# --- 1. Obtain the exact historical baseline schema from the recorded revision
( cd "${REPO_ROOT}" && git show "${BASELINE_REF}:api/prisma/schema.prisma" ) > "${BASELINE_PRISMA}"
if ! grep -q '^model ' "${BASELINE_PRISMA}"; then
  echo "[provision] ERROR: baseline schema.prisma has no models (bad revision?)" >&2
  exit 3
fi
BASELINE_MODELS="$(grep -c '^model ' "${BASELINE_PRISMA}")"
echo "[provision] baseline models=${BASELINE_MODELS}"

# --- 2. Generate the baseline DDL from the recorded datamodel ---------------
( cd "${API_DIR}" && node "${PRISMA_BIN}" migrate diff \
    --from-empty \
    --to-schema-datamodel "${BASELINE_PRISMA}" \
    --script ) > "${BASELINE_SQL}"
if ! grep -qi '^CREATE TABLE' "${BASELINE_SQL}"; then
  echo "[provision] ERROR: generated baseline DDL contains no CREATE TABLE" >&2
  exit 4
fi
echo "[provision] baseline DDL statements=$(grep -ci '^CREATE TABLE' "${BASELINE_SQL}") tables"

# --- 3. Apply the baseline DDL to the fresh disposable schema ---------------
( cd "${API_DIR}" && node "${PRISMA_BIN}" db execute \
    --url "${TARGET_DATABASE_URL}" \
    --file "${BASELINE_SQL}" )
echo "[provision] baseline DDL applied"

# --- 4. Verify schema equivalence (no drift) before resolving migrations ----
( cd "${API_DIR}" && node "${PRISMA_BIN}" migrate diff \
    --from-url "${TARGET_DATABASE_URL}" \
    --to-schema-datamodel "${BASELINE_PRISMA}" \
    --exit-code )
echo "[provision] schema equivalence verified (zero drift vs baseline datamodel)"

# `migrate resolve` / `migrate deploy` do NOT accept `--url`; the datasource
# URL is taken from the schema's `env("DATABASE_URL")`, so supply it via env.
PRISMA_SCHEMA="${API_DIR}/prisma/schema.prisma"

# --- 5. Resolve the historical baseline migrations as applied ---------------
( cd "${API_DIR}" && DATABASE_URL="${TARGET_DATABASE_URL}" node "${PRISMA_BIN}" migrate resolve \
    --schema "${PRISMA_SCHEMA}" \
    --applied 0000_init_baseline )
( cd "${API_DIR}" && DATABASE_URL="${TARGET_DATABASE_URL}" node "${PRISMA_BIN}" migrate resolve \
    --schema "${PRISMA_SCHEMA}" \
    --applied 0001_audit_gl_counter_receipts )
echo "[provision] resolved 0000_init_baseline + 0001_audit_gl_counter_receipts"

# --- 6. Apply the remaining authoritative migrations ------------------------
( cd "${API_DIR}" && DATABASE_URL="${TARGET_DATABASE_URL}" node "${PRISMA_BIN}" migrate deploy \
    --schema "${PRISMA_SCHEMA}" )
echo "[provision] remaining migrations applied"

# --- 7. Verify migration records + canonical reference data -----------------
TARGET_DATABASE_URL="${TARGET_DATABASE_URL}" \
  node "${SCRIPT_DIR}/verify-baseline-provisioning.mjs" "${API_DIR}"
