-- =====================================================================
-- ROLLBACK 009 - remove the Operations role and its grants.
--
-- Safe only while NO user is assigned the Operations role (otherwise those
-- users would be left with a role_id that no longer exists). Check first:
--   SELECT COUNT(*) FROM users u JOIN user_role r ON r.id = u.role_id
--    WHERE r.role_key = 'operations';      -- must be 0
-- The API keeps working after rollback: Operations is optional, and Student
-- Affairs still owns Verification Pending (stages.ts OWNER_ROLES).
-- =====================================================================

DELETE rp FROM `role_permissions` rp
  JOIN `user_role` r ON r.`id` = rp.`role_id`
 WHERE r.`role_key` = 'operations'
   AND NOT EXISTS (SELECT 1 FROM `users` u WHERE u.`role_id` = r.`id`);

DELETE FROM `user_role`
 WHERE `role_key` = 'operations'
   AND NOT EXISTS (SELECT 1 FROM `users` u WHERE u.`role_id` = `user_role`.`id`);

SELECT (SELECT COUNT(*) FROM `user_role` WHERE `role_key` = 'operations') AS operations_role_left;
