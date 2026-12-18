-- =====================================================================
-- ROLLBACK 011 - B2B client attribution on applications
--
-- Only for backing the client-pipeline release OUT. Roll the CODE back first
-- (the 011 code reads applications.client_id), then run this.
--
-- DATA LOSS: drops every lead's client attribution. adm_pipeline and
-- pipeline_user are untouched. Export a backup of `applications` first.
-- =====================================================================

SET SESSION lock_wait_timeout = 10;
SET SESSION innodb_lock_wait_timeout = 10;

ALTER TABLE `applications`
  DROP INDEX IF EXISTS `idx_applications_client`,
  DROP COLUMN IF EXISTS `client_id`;

SHOW COLUMNS FROM `applications` WHERE Field = 'client_id';
