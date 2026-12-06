# Bells University Payment Portal — Production Governance & Invariants

**Status: DOCUMENTATION ONLY.** This file records repository/runtime governance
requirements and the invariants the application relies upon. Nothing in this
file has been applied to production. No Nginx, systemd, GitHub or database
setting is changed by this document — changes require a separate, reviewed
action.

Scope of this document (pre-deployment hardening, Packages G/H/J and §12):

1. Runtime & deployment model
2. Repository governance — required `main` protections (G2)
3. Repository privacy recommendation (G3)
4. Infrastructure configuration & drift (G4)
5. Data retention policy (H)
6. Payment database invariants (§12)
7. PDF capacity & concurrency strategy (J)

---

## 1. Runtime & deployment model (authoritative)

**systemd is authoritative.** The production API is supervised by the unit
`bells-payment-api.service` on the VPS.

- The former PM2 model is **legacy**. `api/ecosystem.config.js` is retained only
  for historical traceability and is **not** used in production. Do not
  `pm2 start`/`pm2 reload` it against production (it would start a second,
  unmanaged API instance invisible to systemd health checks).
- `deploy.sh` no longer references PM2 and no longer performs `git reset --hard`
  or unconditional migrations. It requires an **explicit reviewed target SHA**,
  refuses a dirty working tree, detaches onto that SHA, verifies Node/systemctl
  prerequisites, runs migrations **only** when `APPLY_MIGRATIONS=1` (behind a
  hard `api/scripts/backup.sh` gate), verifies both builds, activates via a
  single `systemctl restart bells-payment-api.service`, runs a health smoke
  test, and documents rollback.
- Operational commands (status/logs/restart) live in
  [`DEPLOYMENT_CHECKLIST.md`](./DEPLOYMENT_CHECKLIST.md) Phase 10.

### Required deployment sequence (G1)

1. Target SHA chosen and recorded.
2. Working tree verified clean; API + frontend builds verified for that SHA.
3. Dependency change review (any `package-lock.json` delta).
4. Migration review (see §5 and the per-migration notes in the final report).
5. **Backup** taken (`api/scripts/backup.sh`) before any migration.
6. Build (API `dist/`, frontend `dist/`).
7. Artifact activation (atomic `rsync` for the SPA; checkout for the API).
8. Service restart **only** for `bells-payment-api.service`.
9. Health verification (`/api/v1/health` + `systemctl is-active`).
10. Rollback instructions available before starting (previous SHA + pre-migration
    backup + `prisma migrate resolve`).

---

## 2. Repository governance — required `main` protections (G2)

Production `main` must be protected so no change reaches it without review and
CI. Required settings (to be applied in GitHub → Settings → Branches; **not**
changed automatically by this remediation):

| Requirement | Setting |
|---|---|
| Pull request required | Require a pull request before merging |
| Approval required | At least **1** approving review; stale reviews dismissed on new commits |
| Sensitive-change review | CODEOWNERS review for sensitive paths (see below) |
| Required status checks | See exact check names below; "Require branches to be up to date" enabled |
| Conversation resolution | Require all review conversations resolved |
| No force push | Block force pushes |
| No deletion | Block branch deletion |
| No CI bypass | Disallow admin/bypass; do not merge on red checks |
| Optional hardening | Require linear history; require signed commits |

### Exact required status checks (match the repo's real workflows)

The repository ships two workflows. Select these **job** checks in branch
protection (GitHub displays them as `<workflow> / <job>`):

| Workflow (`name:`) | Job | Check name to require | What it enforces |
|---|---|---|---|
| `Quality Gates` | `test-api` | `Quality Gates / test-api` | API `eslint --max-warnings 0`; `tsc --noEmit`; `npm run build`; full `jest`; **security** suites (`security\|auth-token-hardening\|rbac\|ssrf\|receipt-ssrf`); `npm audit --omit=dev --audit-level=high` |
| `Quality Gates` | `build-app` | `Quality Gates / build-app` | App `eslint --max-warnings 0`; `tsc --noEmit`; `vitest run`; `npm run build`; `npm audit --omit=dev --audit-level=high` |
| `CodeQL` | `Analyze (javascript-typescript)` | `Analyze (javascript-typescript)` | GitHub CodeQL static analysis (JS/TS) |

Notes:
- Exact strings depend on GitHub's UI version; verify the concrete names in the
  branch-protection "required checks" picker rather than assuming.
- CodeQL also runs on a weekly schedule (`cron: 30 2 * * 1`).
- Do not weaken or remove any gate to make a change merge.

### Sensitive paths (CODEOWNERS candidates)

`api/src/services/payment/**`, `api/src/services/receipt.ts`,
`api/src/routes/webhooks.ts`, `api/prisma/migrations/**`,
`api/prisma/schema.prisma`, `.github/workflows/**`, `deploy.sh`,
`nginx/**`, `api/ecosystem.config.js`.

---

## 3. Repository privacy recommendation (G3)

**Recommendation: make the repository PRIVATE** (or, if it must remain public,
require the mitigations below). Rationale: the repository contains substantial
production architecture — full route map, RBAC role/permission matrix, payment
provider integration (Paystack + ALATPay), deployment topology, systemd/nginx
model, and DB schema. Even with all secrets excluded, this is reconnaissance
material for a live **financial** portal and raises the payoff of any leaked
credential or dependency compromise.

**Not performed automatically.** Visibility must be changed only by an owner.

If it must remain public, minimum mitigations:
- GitHub secret scanning + push protection enabled; no secrets ever committed
  (`.env`, `.env.local`, keys — all git-ignored, see `CRITICAL REMINDERS` in
  `DEPLOYMENT_CHECKLIST.md`).
- CODEOWNERS on the sensitive paths above.
- Branch protections from §2 enforced.

---

## 4. Infrastructure configuration & drift (G4)

There are **three distinct layers** that can set HTTP security headers. They are
not automatically kept in sync; treat drift as expected and verify each layer.

### Layer 1 — Application (Express / Helmet) — `api/src/app.ts`

Helmet is applied to **API responses** and sets, among others:

- `Content-Security-Policy` with `default-src 'self'`; `script-src 'self'` +
  ALATPay SDK origins (`https://web.alatpay.ng`,
  `https://alatpay-client.azurewebsites.net`); `frame-src`/`child-src` include
  Paystack/WEMA/ALAT + ALATPay SDK origins; `connect-src` includes the ALATPay
  merchant/API origins (`https://alatpay.azure-api.net`,
  `https://apibox.alatpay.ng`); `object-src 'none'`; `frame-ancestors 'self'`;
  `upgrade-insecure-requests`.
- `Strict-Transport-Security` **only** when `NODE_ENV=production` (dev/test over
  plain HTTP is never pinned to HTTPS).
- `X-Content-Type-Options: nosniff`, `X-Frame-Options` (sameorigin),
  `Referrer-Policy: strict-origin-when-cross-origin`,
  `Cross-Origin-Opener-Policy: same-origin`,
  `Cross-Origin-Resource-Policy: same-origin`, and an explicit
  `Permissions-Policy` (deny by default).

### Layer 2 — Checked-in Nginx — `nginx/*.conf`

- `payment.bellsuniversity.edu.ng.conf` (SPA host): sets HSTS, `nosniff`,
  `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`, and a
  **baseline CSP**. That baseline CSP **deliberately omits the ALATPay SDK
  origins** (`script-src`/`frame-src`/`child-src`), with the future additions
  kept in a clearly-marked "PROPOSED — DO NOT APPLY LIVE YET" block.
- `paymentapi.bellsuniversity.edu.ng.conf` (API reverse proxy): sets the same
  baseline security headers; **no CSP** (Helmet emits it); forwards the client IP
  with `X-Forwarded-For $remote_addr` (**overwrite**, not append — do not blindly
  trust a forwarded chain); `client_max_body_size 50M`; `proxy_buffering off`;
  passes `/api/v1/health`; denies hidden files.

### Layer 3 — Production Nginx (host-specific)

**NOT verifiable from this repository.** The live configuration on the VPS must
be diffed against the checked-in `nginx/*.conf` during a maintenance window.
**Do not claim the live host is identical to the repo** until that diff is done
and recorded. This document records the *expected* state, not a verified one.

### Known binding drift (must be handled together)

If `ALATPAY_USE_POPUP_CHECKOUT=true` is enabled in the backend, the **frontend**
Nginx CSP (`payment.bellsuniversity.edu.ng.conf` line 74) **must** be augmented
with the ALATPay SDK origins in `script-src`, `frame-src`, `child-src`, and
`connect-src`, **before** flipping the flag — otherwise the browser blocks the
SDK and the student sees a graceful error UI. Required sequence: nginx edit →
`nginx -t` → reload → *then* flip the systemd env flag → restart
`bells-payment-api`. See `DEPLOYMENT_CHECKLIST.md` §C/§D.

**Do not modify production Nginx as part of this remediation.** No private keys
or secrets belong in any checked-in config.

---

## 5. Data retention policy (H)

**Policy only — no destructive retention is implemented.** Financial/accounting
records must **never** be purged merely to save space.

### Classification

| Class | Meaning | Disposal |
|---|---|---|
| **Permanent / financial** | Money movement + its evidence | Never delete; archive only |
| **Regulatory / audit** | Who did what, when | Retain long (≥ 7 years); archive, then delete only on legal sign-off |
| **Operational** | Delivery/observability logs | Bounded retention (rotate/prune) |
| **Temporary** | Rebuildable scratch/staging artifacts | Short TTL; auto-delete |

### Per-object guidance

| Object (table / location) | Class | Key timestamp | Recommended retention | Action |
|---|---|---|---|---|
| `transactions` | Permanent | `createdAt`/`updatedAt` | **Indefinite** | Never purge |
| `invoices` | Permanent | `createdAt` | **Indefinite** | Never purge |
| `receipts` | Permanent | `createdAt` | **Indefinite** | Never purge |
| `general_ledger` | Permanent | `createdAt` | **Indefinite** | Never purge |
| `settlements` | Permanent | `createdAt` | **Indefinite** | Never purge |
| `refunds` | Permanent | `createdAt` | **Indefinite** | Never purge |
| `audit_logs` | Regulatory/audit | `createdAt` | ≥ 7 years, then archive | Archive before any prune; never purge financial-linked rows |
| `webhook_events` | Regulatory/audit | `createdAt` | ≥ 2–7 years (evidence of provider delivery); payload is provider-sourced, not authoritative for money | Retain; prune only very old processed rows after export |
| `email_delivery_logs` | Operational | `createdAt` | 12 months rolling | Prune processed rows older than window |
| `refresh_tokens` | Operational/security | `createdAt`, `expiresAt`, `revokedAt` | 30–90 days after `expiresAt`/`revokedAt` | Prune expired/revoked rows; keep while `lastUsedAt` recent |
| `report_exports` | Operational | `createdAt`, `expiresAt` | Honor `expiresAt` for the **artifact**; keep the row (metadata) 12–24 months | Delete artifact at `expiresAt`; keep audit metadata |
| `import_runs` / `import_rows` | Operational | `startedAt` | 12–24 months | `import_rows` cascade with its run; `temporaryPassword` column should not be retained long-term (see below) |
| `student_upload_stages` / rows | Temporary | `createdAt` | Hours–days (until confirm or expiry) | Auto-expire; never a system of record |
| Generated report files (`REPORT_EXPORT_DIR`, default `api/tmp/reports/`) | Temporary | file mtime / `expiresAt` | Delete at `expiresAt`; sweep orphans | `deleteReportArtifact()` on expiry |
| DB backups (`/var/backups`, `api/storage/backups/`) | Regulatory | file mtime | ≥ 30 days daily; off-site copy nightly | See `DEPLOYMENT_CHECKLIST.md` Phase 7 |

Additional rules:
- `ImportRow.temporaryPassword` (bulk-import initial credentials) must be cleared
  or overwritten shortly after successful delivery — do not retain plaintext
  initial passwords.
- Any retention job must be **reviewed and approved** before activation; it must
  be additive (delete/archive only), reversible where possible, and must never
  span financial tables.
- Retention execution belongs to a reviewed maintenance task, not an ad-hoc
  script.

---

## 6. Payment database invariants (§12)

These are the invariants the application relies upon. They are enforced in code
via transactions, unique constraints, conditional updates and idempotency; they
must be preserved by any future change.

| Domain | Invariant |
|---|---|
| **Transaction** | A provider payment must not create multiple successful financial effects (one effect per successful settlement). |
| **Invoice** | `amountPaid` equals legitimate posted payments under the portal's accounting rules. |
| **Receipt** | A successful payment transaction must not generate duplicate receipts (unique receipt-per-transaction constraint). |
| **General Ledger** | Every financial posting remains balanced (debits = credits). |
| **Webhook** | Repeated delivery is idempotent (provider event id uniqueness + processed state). |
| **Refund** | A refund never exceeds the legitimately refundable amount. |
| **Settlement** | Provider settlement/reconciliation must not duplicate a financial posting. |
| **Authorization** | Frontend permissions are **never** authoritative — every endpoint re-checks server-side. |
| **Queue** | Redis/BullMQ is **never** the sole source of financial truth; durable DB state is authoritative. |
| **Payment provider** | A browser/provider callback alone is never sufficient proof of success — only verified backend/provider state is authoritative. |

Concurrency is enforced with transactional compare-and-set / conditional
`updateMany` gates and DB-level uniqueness, not with in-memory locks.

---

## 7. PDF capacity & concurrency strategy (J)

Receipt/report PDF rendering uses one shared hardened Chromium launcher
(`api/src/services/pdfLauncher.ts`). Chromium is expensive, so browser creation
is **bounded**:

- **Bounded semaphore** around every browser launch:
  - `PDF_MAX_CONCURRENT` (default **4**) — max simultaneous Chromium launches
    **per API process**.
  - `PDF_MAX_QUEUE` (default **50**) — max queued waiters; beyond this, requests
    fail fast.
  - `PDF_ACQUIRE_TIMEOUT_MS` (default **30000**) — max wait for a free slot.
- **Fail-closed degradation:** when saturated/timed-out the request gets a clean
  HTTP **503** (`AppError`), never an unbounded spawn and never a crash. It does
  **not** mutate financial state — receipt **creation** and receipt **PDF
  rendering** are separate concerns.
- **Browsers/pages always closed:** callers use `closeBrowserSafe(...)` in a
  `finally`; the render slot is released from the same cleanup on both the
  success and failure paths.
- **Timeout behaviour:** `protocolTimeout: 60000` bounds a hung render so it
  cannot wedge a worker forever.
- **Queue behaviour at volume:** async report exports and receipt generation run
  through BullMQ with their own worker concurrency (`report.export` = 2,
  `receipt.generate` = 3, `email.send` = 4 — see `api/src/config/queue.ts`), so
  large/report-scale work is naturally serialized behind a queue rather than the
  HTTP request path.

**Scope:** the semaphore is process-local. Fleet-wide concurrent browsers ≈
`PDF_MAX_CONCURRENT × workerCount`. Size accordingly, and rely on the OS/ulimit
and the DB connection budget as the outer bound.

Sandbox is always enabled (no `--no-sandbox` / `--disable-setuid-sandbox`); the
prohibited-switch list is enforced at launch time.

Tests: `api/src/__tests__/pdf-capacity-limit.test.ts` (bounds, queue-full
rejection, timeout, idempotent release, launcher wiring) and
`api/src/__tests__/pdf-redaction-security.test.ts` (single launcher, sandbox
invariants).

---

## 8. Known risks

The classified P0–P3 risk register is maintained in the pre-deployment
engineering report delivered with this remediation. This document intentionally
does not duplicate it.
