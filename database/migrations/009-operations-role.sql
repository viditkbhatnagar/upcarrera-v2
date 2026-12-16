-- =====================================================================
-- 009 - Operations / Admission team role (admission workflow, payment-first)
--
-- The developer note of 16 Dec 2026 splits verification from post-enrolment:
--   Operations / Admission team  owns Verification Pending (Enroll Now / Reject)
--                                and SEES every application read-only.
--   Student Affairs              receives Enrolled students (post-enrolment).
--
-- This adds the role row (role_key 'operations') and gives it the same CRM
-- permissions Student Affairs holds today, since Operations now does the job
-- Student Affairs did (review documents, approve/convert, reject, send back).
--
-- SAFETY. Strictly additive DML: one user_role row and its grants. No table or
-- column is touched; no existing grant is changed. Re-runnable: every statement
-- is guarded, so a second run only prints the same verification numbers.
--
-- ORDER. The API does NOT require this role to boot (it is optional in
-- RoleRegistryService), so code and migration can go in either order. Until
-- Operations users exist, Student Affairs keeps doing verification
-- (apps/api/src/workflow/stages.ts OWNER_ROLES). After applying, pm2 reload the
-- API so the role registry and permission cache pick the role up, then assign
-- the admission-team users to "Operations" on the Roles screen.
--
-- APPLY via CyberPanel phpMyAdmin: select lms_upcarrera FIRST, Export (backup),
-- then Import this file. Avoids information_schema on purpose (the #1044 / #1109
-- phpMyAdmin quirks on the prod MariaDB). Needs 002 (role_key, permissions,
-- role_permissions) — applied in production since 2026-10-05.
--
-- All literals are ASCII; every comparison is column = literal, so mixed
-- legacy collations cannot raise "Illegal mix of collations".
-- =====================================================================

SET SESSION lock_wait_timeout = 10;
SET SESSION innodb_lock_wait_timeout = 10;

-- ---------------------------------------------------------------------
-- 1. The role row. id is AUTO_INCREMENT (never hard-coded; the API resolves
--    roles by role_key). Skipped if role_key 'operations' already exists.
-- ---------------------------------------------------------------------
INSERT INTO `user_role` (`title`, `role_key`, `created_at`)
SELECT 'Operations', 'operations', UTC_TIMESTAMP() FROM DUAL
 WHERE NOT EXISTS (SELECT 1 FROM `user_role` WHERE `role_key` = 'operations');

-- ---------------------------------------------------------------------
-- 2. Grants: copy every live grant Student Affairs holds to Operations.
--    Never role 1 (Super Admin bypasses PermissionsGuard anyway).
-- ---------------------------------------------------------------------
INSERT INTO `role_permissions` (`role_id`, `permission_id`, `created_on`)
SELECT ops.`id`, sa_rp.`permission_id`, UTC_TIMESTAMP()
  FROM `user_role` ops
  JOIN `user_role` sa ON sa.`role_key` = 'student_affairs'
  JOIN `role_permissions` sa_rp ON sa_rp.`role_id` = sa.`id` AND sa_rp.`deleted_at` IS NULL
 WHERE ops.`role_key` = 'operations' AND ops.`id` <> 1
   AND NOT EXISTS (SELECT 1 FROM `role_permissions` rp
                    WHERE rp.`role_id` = ops.`id`
                      AND rp.`permission_id` = sa_rp.`permission_id`
                      AND rp.`deleted_at` IS NULL);

-- ---------------------------------------------------------------------
-- 3. Verification: operations_role = 1, and its grant count equals Student
--    Affairs' (ops_grants = sa_grants).
-- ---------------------------------------------------------------------
SELECT
  (SELECT COUNT(*) FROM `user_role` WHERE `role_key` = 'operations') AS operations_role,
  (SELECT COUNT(*) FROM `role_permissions` rp JOIN `user_role` r ON r.`id` = rp.`role_id`
    WHERE r.`role_key` = 'operations' AND rp.`deleted_at` IS NULL) AS ops_grants,
  (SELECT COUNT(*) FROM `role_permissions` rp JOIN `user_role` r ON r.`id` = rp.`role_id`
    WHERE r.`role_key` = 'student_affairs' AND rp.`deleted_at` IS NULL) AS sa_grants;
