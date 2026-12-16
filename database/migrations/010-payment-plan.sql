-- =====================================================================
-- 010 - Payment plan + student receipt uploads (payment-first admission flow)
--
-- Developer note of 16 Dec 2026:
--   * the counsellor builds a payment plan (instalments, or a third-party loan)
--     and Save & Send emails it to the student          -> application_payment_plan(+_item)
--   * the student can upload the receipt from that email, or the counsellor
--     records it; Finance sees who uploaded it           -> application_payment.uploaded_by_type
--
-- SAFETY. Strictly additive: 2 new tables + 2 new NULLable/defaulted columns.
-- No existing row or column changes. Every pre-010 receipt is a counsellor
-- upload, which is exactly the new column's default. Re-runnable (IF NOT EXISTS).
--
-- MariaDB-native syntax on purpose (prod is MariaDB 10.11): `CREATE TABLE IF NOT
-- EXISTS` and `ADD COLUMN IF NOT EXISTS` avoid the information_schema guards that
-- hit #1044 / #1109 in phpMyAdmin on the prod box. (MySQL 8 lacks ADD COLUMN IF
-- NOT EXISTS; CI/local build these from schema.prisma via `prisma db push`.)
--
-- ORDER. Apply BEFORE deploying the code that uses these tables. The magic-link
-- purpose 'receipt' needs no change (purpose is already varchar(16)), and the
-- UPI ID / QR settings live in the existing `settings` table.
--
-- APPLY via CyberPanel phpMyAdmin: select lms_upcarrera FIRST, Export (backup),
-- then Import this file. Verify with the SELECTs at the end.
-- =====================================================================

SET SESSION lock_wait_timeout = 10;
SET SESSION innodb_lock_wait_timeout = 10;

-- ---------------------------------------------------------------------
-- 1. The plan (one per application; editing replaces its items).
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `application_payment_plan` (
  `id`             int NOT NULL AUTO_INCREMENT,
  `application_id` int NOT NULL,
  `plan_type`      varchar(16)   COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'instalment',
  `amount_now`     decimal(10,2) NOT NULL,
  `total_amount`   decimal(10,2) DEFAULT NULL,
  `lender_name`    varchar(120)  COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `loan_reference` varchar(100)  COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `loan_amount`    decimal(10,2) DEFAULT NULL,
  `loan_status`    varchar(32)   COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `loan_notes`     varchar(1000) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `sent_at`        datetime DEFAULT NULL,
  `send_count`     int NOT NULL DEFAULT 0,
  `created_by`     int DEFAULT NULL,
  `created_at`     datetime NOT NULL,
  `updated_by`     int DEFAULT NULL,
  `updated_at`     datetime DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_app_payment_plan_application` (`application_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------
-- 2. Plan lines: the registration fee + each instalment, in order.
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `application_payment_plan_item` (
  `id`         int NOT NULL AUTO_INCREMENT,
  `plan_id`    int NOT NULL,
  `seq`        int NOT NULL,
  `label`      varchar(100)  COLLATE utf8mb4_unicode_ci NOT NULL,
  `kind`       varchar(16)   COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'instalment',
  `amount`     decimal(10,2) NOT NULL,
  `due_date`   date DEFAULT NULL,
  `created_at` datetime NOT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_app_plan_item_plan` (`plan_id`, `seq`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------
-- 3. Who uploaded a receipt (+ the student link it came through).
-- ---------------------------------------------------------------------
ALTER TABLE `application_payment`
  ADD COLUMN IF NOT EXISTS `uploaded_by_type` varchar(16) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'counsellor',
  ADD COLUMN IF NOT EXISTS `source_link_id`   int DEFAULT NULL;

-- ---------------------------------------------------------------------
-- 4. Verification (standalone SELECTs — no information_schema UNIONs).
--    Want: both tables listed, and both columns shown.
-- ---------------------------------------------------------------------
SHOW TABLES LIKE 'application_payment_plan%';
SHOW COLUMNS FROM `application_payment` WHERE Field IN ('uploaded_by_type', 'source_link_id');
