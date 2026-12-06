-- ============================================================================
-- PRE-MIGRATION DATA-SAFETY PREFLIGHT
-- Migration : 20261020000014_receipt_transaction_unique
-- Invariant : ONE successful payment transaction -> AT MOST ONE receipt
--             (UNIQUE index `receipts_transactionId_key` on receipts.transactionId)
-- ----------------------------------------------------------------------------
-- HOW TO USE
--   * Run this ENTIRE script against a RESTORED COPY of the production database
--     (never against live production) BEFORE applying the migration.
--   * EVERY result set below MUST be EMPTY. An empty result for a check means
--     the data satisfies the corresponding safety condition.
--   * If ANY result set returns rows -> STOP. DO NOT clean, delete, merge,
--     rewrite or "repair" receipts, transactions, invoices or ledger data.
--     Report the offending rows (id + transactionId) and obtain an explicit
--     data-remediation decision first. The migration itself will also fail
--     atomically if duplicates exist -- that failure is the intended fail-safe.
--   * This script is READ-ONLY: it contains only SELECT statements and changes
--     nothing. It is NOT part of Prisma Migrate and is never auto-applied.
-- ============================================================================

-- CHECK 1 -- DUPLICATE TRANSACTION RECEIPTS (the constraint-blocking condition)
-- The exact rows that would make ADD UNIQUE INDEX fail. MUST be empty.
SELECT r.transactionId AS duplicate_transaction_id,
       COUNT(*)        AS receipt_count,
       GROUP_CONCAT(r.id ORDER BY r.id) AS receipt_ids,
       GROUP_CONCAT(r.receiptNumber ORDER BY r.id) AS receipt_numbers
FROM `receipts` r
GROUP BY r.transactionId
HAVING COUNT(*) > 1;

-- CHECK 2 -- NULL TRANSACTION IDS
-- receipts.transactionId is NOT NULL in the Prisma schema, but the table was
-- created out-of-band, so verify the DB actually enforces it.
SELECT r.id AS receipt_id, r.receiptNumber
FROM `receipts` r
WHERE r.transactionId IS NULL;

-- CHECK 3a -- ORPHAN RELATIONSHIPS: receipt.transactionId -> transactions.id
SELECT r.id AS receipt_id, r.transactionId AS missing_transaction_id
FROM `receipts` r
LEFT JOIN `transactions` t ON t.id = r.transactionId
WHERE t.id IS NULL;

-- CHECK 3b -- ORPHAN RELATIONSHIPS: receipt.invoiceId -> invoices.id
SELECT r.id AS receipt_id, r.invoiceId AS missing_invoice_id
FROM `receipts` r
LEFT JOIN `invoices` i ON i.id = r.invoiceId
WHERE r.invoiceId IS NOT NULL
  AND i.id IS NULL;

-- CHECK 3c -- ORPHAN RELATIONSHIPS: receipt.studentId -> users.id
SELECT r.id AS receipt_id, r.studentId AS missing_student_id
FROM `receipts` r
LEFT JOIN `users` u ON u.id = r.studentId
WHERE u.id IS NULL;

-- CHECK 4a -- TRANSACTION/INVOICE CONSISTENCY: receipt.invoiceId must equal the
-- transaction's invoiceId (NULL-safe: both NULL or both equal).
SELECT r.id AS receipt_id,
       r.transactionId,
       r.invoiceId        AS receipt_invoice_id,
       t.invoiceId        AS transaction_invoice_id
FROM `receipts` r
JOIN `transactions` t ON t.id = r.transactionId
WHERE NOT (r.invoiceId <=> t.invoiceId);

-- CHECK 4b -- TRANSACTION/STUDENT CONSISTENCY: receipt.studentId must equal the
-- owning transaction's userId.
SELECT r.id AS receipt_id,
       r.transactionId,
       r.studentId AS receipt_student_id,
       t.userId    AS transaction_user_id
FROM `receipts` r
JOIN `transactions` t ON t.id = r.transactionId
WHERE r.studentId <> t.userId;

-- CHECK 5a -- RECEIPT MUST BELONG TO A SUCCESSFUL TRANSACTION
-- A receipt must only exist for a SUCCESS transaction (a receipt for a
-- pending/failed/reversed transaction is a financial inconsistency).
SELECT r.id AS receipt_id,
       r.transactionId,
       t.status AS transaction_status
FROM `receipts` r
JOIN `transactions` t ON t.id = r.transactionId
WHERE t.status <> 'SUCCESS';

-- CHECK 5b -- PARTIAL-PAYMENT CONSISTENCY: per invoice, the sum of non-voided
-- receipt amounts must equal invoices.amountPaid (0.01 rounding tolerance).
SELECT i.id AS invoice_id,
       i.amountPaid                          AS invoice_amount_paid,
       COALESCE(SUM(r.paidAmount), 0)        AS receipts_paid_sum,
       i.amountPaid - COALESCE(SUM(r.paidAmount), 0) AS drift
FROM `invoices` i
LEFT JOIN `receipts` r ON r.invoiceId = i.id AND r.isVoided = 0
GROUP BY i.id, i.amountPaid
HAVING ABS(i.amountPaid - COALESCE(SUM(r.paidAmount), 0)) > 0.01;

-- CHECK 6 -- EXISTING DUPLICATE RECEIPT NUMBERS
-- Should already be impossible (receipts.receiptNumber is UNIQUE), but confirm.
SELECT r.receiptNumber, COUNT(*) AS occurrences, GROUP_CONCAT(r.id ORDER BY r.id) AS receipt_ids
FROM `receipts` r
GROUP BY r.receiptNumber
HAVING COUNT(*) > 1;

-- CHECK 7 -- FINANCIAL CONSISTENCY: line-item arithmetic on each receipt.
-- totalAmount must equal paidAmount + convenienceFee + serviceCharge + gatewayFee.
SELECT r.id AS receipt_id,
       r.receiptNumber,
       r.totalAmount,
       (r.paidAmount + r.convenienceFee + r.serviceCharge + r.gatewayFee) AS computed_total,
       r.totalAmount - (r.paidAmount + r.convenienceFee + r.serviceCharge + r.gatewayFee) AS drift
FROM `receipts` r
WHERE ABS(r.totalAmount - (r.paidAmount + r.convenienceFee + r.serviceCharge + r.gatewayFee)) > 0.01;

-- CHECK 8 -- FINANCIAL CONSISTENCY: receipt base amount vs transaction amount.
-- paidAmount is the base (fee) portion attributable to the transaction. It must
-- never exceed the transaction amount. Flag receipts larger than their parent
-- transaction (0.01 tolerance for provider rounding).
SELECT r.id AS receipt_id,
       r.transactionId,
       r.paidAmount        AS receipt_paid_amount,
       t.amount            AS transaction_amount,
       r.paidAmount - t.amount AS drift
FROM `receipts` r
JOIN `transactions` t ON t.id = r.transactionId
WHERE r.paidAmount - t.amount > 0.01;

-- ============================================================================
-- SUMMARY
--   All eight checks above MUST return zero rows. If they do, the database is
--   safe to accept the UNIQUE(receipts.transactionId) constraint. If any check
--   returns rows, STOP and report -- do not modify financial data.
-- ============================================================================
