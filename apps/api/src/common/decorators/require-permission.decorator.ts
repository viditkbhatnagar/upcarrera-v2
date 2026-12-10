import { SetMetadata } from '@nestjs/common';

export const PERMISSION_KEY = 'permission';

/**
 * Requires the acting user's role to hold at least ONE of the given permission
 * slugs (rows in `permissions.slug`, granted via `role_permissions`). Passing a
 * single slug is the common case; passing several means "any of these" (OR) — e.g.
 * a document route accepting either `crm:applications.edit` or `crm:finance.manage`.
 *
 * Enforced by {@link PermissionsGuard}. Slugs mirror the legacy
 * permission_helper.php values (e.g. 'consultants/create', 'roles/index',
 * 'roles-permissions/delete'). Super Admin (role_id === 1) bypasses all
 * checks — this replaces the legacy inverted admin deny-list with a clean
 * allow-list plus a super-admin override.
 */
export const RequirePermission = (...slugs: string[]) => {
  // Fail fast: a zero-slug call would store [] and leave the route UNPROTECTED
  // (the guard treats an empty requirement as "nothing to enforce").
  if (slugs.length === 0) {
    throw new Error('RequirePermission requires at least one permission slug');
  }
  return SetMetadata(PERMISSION_KEY, slugs);
};
