-- =====================================================================
-- 011 - B2B client attribution on applications
--
-- Sharon: "apart from the counsellor the option to add the B2B client into
-- the system". The old CRM let a lead be filed under an Admission Pipeline of
-- Consultant / Client / Direct, with a B2B client organisation (MAZ, IALM,
-- Wilshire Education ...) as the attributed party.
--
--   * applications.adm_pipeline (already exists) holds consultant | client | direct
--   * applications.client_id    (NEW)             the B2B client's users.id
--
-- WHY A NEW COLUMN. applications.pipeline_user is what record access uses to
-- decide WHO OWNS a lead (the counsellor). A B2B client is a users row with
-- role_id = 8; putting its id in pipeline_user would make the lead vanish from
-- its own counsellor's list. pipeline_user keeps meaning "owning counsellor"
-- and never holds a client id; the client lives only in client_id.
--
-- SAFETY. Strictly additive: 1 NULLable column + 1 index. No existing row or
-- column changes; every current application simply has client_id NULL.
-- Re-runnable (IF NOT EXISTS). No data backfill.
--
-- MariaDB-native syntax on purpose (prod is MariaDB 10.11): `ADD COLUMN IF NOT
-- EXISTS` / `ADD INDEX IF NOT EXISTS` avoid the information_schema guards that
-- hit #1044 / #1109 in phpMyAdmin on the prod box. (MySQL 8 lacks these; CI and
-- local build the schema from schema.prisma via `prisma db push`.)
--
-- ORDER. Apply BEFORE deploying the code that reads/writes client_id.
--
-- APPLY via CyberPanel phpMyAdmin: select lms_upcarrera FIRST, Export (backup),
-- then Import this file. Verify with the SHOW COLUMNS / SHOW INDEX at the end.
-- =====================================================================

SET SESSION lock_wait_timeout = 10;
SET SESSION innodb_lock_wait_timeout = 10;

ALTER TABLE `applications`
  ADD COLUMN IF NOT EXISTS `client_id` int DEFAULT NULL,
  ADD INDEX IF NOT EXISTS `idx_applications_client` (`client_id`);

-- ---------------------------------------------------------------------
-- Verification (standalone statements - no information_schema UNIONs).
-- Want: one client_id row (int, NULL allowed) and one idx_applications_client.
-- ---------------------------------------------------------------------
SHOW COLUMNS FROM `applications` WHERE Field = 'client_id';
SHOW INDEX FROM `applications` WHERE Key_name = 'idx_applications_client';
