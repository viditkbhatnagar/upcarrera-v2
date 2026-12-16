-- =====================================================================
-- ROLLBACK 010 - Payment plan + student receipt uploads
--
-- Only for backing the payment-first release OUT. Roll the CODE back first
-- (the 010 code reads these tables/columns), then run this.
--
-- DATA LOSS: drops every saved payment plan and the "uploaded by student"
-- marker on receipts. Receipts themselves (application_payment rows) are kept.
-- Export a backup of the two plan tables before running.
-- =====================================================================

SET SESSION lock_wait_timeout = 10;
SET SESSION innodb_lock_wait_timeout = 10;

DROP TABLE IF EXISTS `application_payment_plan_item`;
DROP TABLE IF EXISTS `application_payment_plan`;

ALTER TABLE `application_payment`
  DROP COLUMN IF EXISTS `uploaded_by_type`,
  DROP COLUMN IF EXISTS `source_link_id`;

SHOW TABLES LIKE 'application_payment_plan%';
