import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import { PrismaService } from '../prisma/prisma.service';
import { UserInviteService } from '../integrations/user-invite.service';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { UserStateService } from '../common/user-state.service';
import { RecordAccessService, type AccessUser } from '../workflow/record-access.service';
import { StorageService } from '../files/storage.service';
import type { UploadedFileType } from '../files/uploaded-file.type';
import { sniffProofMime } from '../workflow/proof-file';
import { SETTING_UPI_ID, SETTING_UPI_QR } from '../workflow/admission/payment-settings.service';
import { CreateUserDto } from './dto/create-user.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import { ResetPasswordDto, ChangePasswordDto } from './dto/password.dto';
import { AssignRolePermissionsDto } from './dto/role-permission.dto';
import { CreatePermissionDto, UpdatePermissionDto } from './dto/permission.dto';
import { CreateRoleDto, UpdateRoleDto } from './dto/role.dto';
import { UpdateMeDto } from './dto/update-me.dto';
import { SwitchRoleDto } from './dto/switch-role.dto';

import { stripUserSecrets, type UserSecretField } from '../common/user-secrets';
const DEFAULT_PAGE = 1;
const DEFAULT_LIMIT = 20;
const BCRYPT_ROUNDS = 10;
/** Only a Super Admin may reset, edit, or create another Super Admin (M3). */
const SUPER_ADMIN_ROLE_ID = 1;

export interface Paginated<T> {
  items: T[];
  total: number;
  page: number;
  limit: number;
}

/**
 * Port of CI4 App/Admin, User_role, Permissions, Roles_permission, Notifications
 * controllers + settings_helper. Staff-facing platform administration.
 *
 * Conventions (legacy schema uses manual timestamps + soft-delete):
 *  - list/get filter `where: { deleted_at: null }`
 *  - delete = set `deleted_at` to a JS Date (never hard-delete)
 *  - create/update set created_at/updated_at explicitly from a JS Date
 */
/** A UPI virtual payment address: handle@psp (e.g. upcarrera@okicici). */
const UPI_ID_RE = /^[a-zA-Z0-9._-]{2,256}@[a-zA-Z][a-zA-Z0-9.-]{1,64}$/;
const MAX_QR_BYTES = 2 * 1024 * 1024;

@Injectable()
export class PlatformService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly userState: UserStateService,
    private readonly access: RecordAccessService,
    private readonly invite: UserInviteService,
    private readonly storage: StorageService,
  ) {}

  /**
   * Flush the short-TTL caches that freeze a user's live role/status, so a
   * role change or deactivation takes effect at once rather than after the TTL
   * (CRITIQUE #13). The TTL stays as a backstop.
   */
  private invalidateUserCaches(userId: number): void {
    this.userState.invalidate(userId);
    this.access.invalidate(userId);
  }

  private normalisePaging(page?: number, limit?: number) {
    const safePage = Number.isFinite(page) && (page as number) > 0 ? Math.floor(page as number) : DEFAULT_PAGE;
    const safeLimit = Number.isFinite(limit) && (limit as number) > 0 ? Math.floor(limit as number) : DEFAULT_LIMIT;
    return { page: safePage, limit: safeLimit, skip: (safePage - 1) * safeLimit, take: safeLimit };
  }

  /** Remove every credential column — see common/user-secrets.ts. */
  private sanitizeUser<T extends object>(user: T): Omit<T, UserSecretField> {
    return stripUserSecrets(user);
  }

  // ---------------------------------------------------------------------------
  // Users (App/Admin)
  // ---------------------------------------------------------------------------

  async findUsers(
    page?: number,
    limit?: number,
    roleId?: number,
    excludeRoleId?: number,
    search?: string,
  ): Promise<Paginated<unknown>> {
    const { skip, take, page: p, limit: l } = this.normalisePaging(page, limit);
    const term = search?.trim();
    const where = {
      deleted_at: null,
      // roleId (exact role) and excludeRoleId (everything but a role, e.g. staff
      // = "not student") are mutually exclusive; exact match wins if both given.
      ...(roleId !== undefined
        ? { role_id: roleId }
        : excludeRoleId !== undefined
          ? { role_id: { not: excludeRoleId } }
          : {}),
      // Server-side search across ALL pages (MySQL collation is case-insensitive).
      ...(term
        ? {
            OR: [
              { name: { contains: term } },
              { email: { contains: term } },
              { username: { contains: term } },
              { employee_code: { contains: term } },
            ],
          }
        : {}),
    };

    const [rows, total] = await Promise.all([
      this.prisma.users.findMany({ where, skip, take, orderBy: { id: 'desc' } }),
      this.prisma.users.count({ where }),
    ]);

    return { items: rows.map((u) => this.sanitizeUser(u)), total, page: p, limit: l };
  }

  async findUser(id: number) {
    const user = await this.prisma.users.findFirst({ where: { id, deleted_at: null } });
    if (!user) {
      throw new NotFoundException('User not found');
    }
    return this.sanitizeUser(user);
  }

  async createUser(dto: CreateUserDto, actorRoleId?: number | null) {
    // M3: a non-Super-Admin cannot create a Super Admin account — a privilege-
    // escalation path, mirroring the same guard on updateUser.
    if (
      actorRoleId !== SUPER_ADMIN_ROLE_ID &&
      Number((dto as { role_id?: number | string }).role_id) === SUPER_ADMIN_ROLE_ID
    ) {
      throw new ForbiddenException('Only a Super Admin can grant the Super Admin role.');
    }

    // Refuse a duplicate email. Without this, a double-clicked "Add User" (or a retry
    // after a flaky request) created a SECOND row for the same login — and because
    // login and a self-serve reset could resolve different rows, the account became
    // impossible to sign into even after resetting. One email = one live account.
    const email = (dto as { email?: string }).email?.trim();
    if (email) {
      const clash = await this.prisma.users.findFirst({
        where: { email, deleted_at: null },
        select: { id: true },
      });
      if (clash) {
        throw new ConflictException('A user with this email already exists.');
      }
    }

    const now = new Date();
    // The Add User form no longer collects a password: generate a strong temporary
    // one and email it to the user (per ops — the password lives in the email, not
    // on the admin's screen). An admin/API-supplied password still wins.
    const tempPassword = dto.password ?? this.invite.generateTempPassword();
    const { password: _suppliedPassword, ...rest } = dto;
    const hashed = await bcrypt.hash(tempPassword, BCRYPT_ROUNDS);

    const created = await this.prisma.users.create({
      data: {
        ...rest,
        password: hashed,
        created_at: now,
        updated_at: now,
      },
    });

    // Email the invite with the temporary password. Never let an email failure undo
    // a successful user creation — report it so the admin can resend / reset instead.
    const inviteSent = dto.password ? false : await this.invite.sendInvite(created, tempPassword);

    return { ...this.sanitizeUser(created), invite_sent: inviteSent };
  }

  async updateUser(id: number, dto: UpdateUserDto, actorRoleId?: number | null) {
    const target = await this.findUser(id); // 404 if missing/soft-deleted

    // M3: a non-Super-Admin cannot edit a Super Admin account, nor elevate anyone
    // (including themselves) to Super Admin — both are privilege-escalation paths.
    if (actorRoleId !== SUPER_ADMIN_ROLE_ID) {
      if (target.role_id === SUPER_ADMIN_ROLE_ID) {
        throw new ForbiddenException('Only a Super Admin can edit a Super Admin account.');
      }
      if (Number((dto as { role_id?: number | string }).role_id) === SUPER_ADMIN_ROLE_ID) {
        throw new ForbiddenException('Only a Super Admin can grant the Super Admin role.');
      }
    }

    const now = new Date();
    const { password, ...rest } = dto;
    const hashedPassword =
      password !== undefined ? await bcrypt.hash(password, BCRYPT_ROUNDS) : undefined;

    const updated = await this.prisma.users.update({
      where: { id },
      data: {
        ...rest,
        ...(hashedPassword !== undefined
          ? // Admin setting another user's password invalidates that user's older
            // sessions (JwtStrategy), same as an explicit reset. Migration 004.
            { password: hashedPassword, password_changed_at: now }
          : {}),
        updated_at: now,
      },
    });
    // A role_id or status change here must not wait out the guards' TTL.
    this.invalidateUserCaches(id);
    return this.sanitizeUser(updated);
  }

  async removeUser(id: number) {
    await this.findUser(id); // 404 if missing/already soft-deleted
    const now = new Date();
    await this.prisma.users.update({
      where: { id },
      data: { deleted_at: now, updated_at: now },
    });
    // Deactivation (soft-delete) must take effect at once, not after the TTL.
    this.invalidateUserCaches(id);
    return { id };
  }

  /**
   * Admin password reset. Ports App/Admin::reset_password.
   * Sets a new username (uniqueness-checked against other live users) + a fresh
   * bcrypt password, and snapshots the old hash into `prev_password`. No
   * current-password check — this is an administrative override.
   */
  async resetPassword(id: number, dto: ResetPasswordDto, actorRoleId?: number | null) {
    const user = await this.prisma.users.findFirst({
      where: { id, deleted_at: null },
    });
    if (!user) {
      throw new NotFoundException('User not found');
    }
    // M3: only a Super Admin can reset a Super Admin — otherwise anyone with
    // consultants/edit could take over the highest-privilege account.
    if (user.role_id === SUPER_ADMIN_ROLE_ID && actorRoleId !== SUPER_ADMIN_ROLE_ID) {
      throw new ForbiddenException('Only a Super Admin can reset a Super Admin account.');
    }

    if (dto.username !== undefined) {
      const clash = await this.prisma.users.findFirst({
        where: { username: dto.username, deleted_at: null, NOT: { id } },
        select: { id: true },
      });
      if (clash) {
        throw new ConflictException('Username already exists');
      }
    }

    const now = new Date();
    const hashed = await bcrypt.hash(dto.password, BCRYPT_ROUNDS);

    const updated = await this.prisma.users.update({
      where: { id },
      data: {
        ...(dto.username !== undefined ? { username: dto.username } : {}),
        prev_password: user.password ?? null,
        password: hashed,
        // Admin break-glass reset: invalidate the user's existing sessions
        // (JwtStrategy rejects tokens older than this). Migration 004.
        password_changed_at: now,
        updated_at: now,
      },
    });
    return this.sanitizeUser(updated);
  }

  /**
   * Self-service password change. Ports App/Profile::reset_password, hardened
   * with a current-password verification the legacy form lacked. Never touches
   * the username. The acting user id comes from the JWT, not the body.
   */
  async changePassword(id: number, dto: ChangePasswordDto) {
    const user = await this.prisma.users.findFirst({
      where: { id, deleted_at: null },
    });
    if (!user) {
      throw new NotFoundException('User not found');
    }

    const matches =
      typeof user.password === 'string' &&
      user.password.length > 0 &&
      (await bcrypt.compare(dto.current_password, user.password));
    if (!matches) {
      throw new UnauthorizedException('Current password is incorrect');
    }

    const now = new Date();
    const hashed = await bcrypt.hash(dto.password, BCRYPT_ROUNDS);

    await this.prisma.users.update({
      where: { id },
      data: {
        prev_password: user.password ?? null,
        password: hashed,
        // A password change invalidates sessions issued before it (JwtStrategy),
        // including this one — the user re-logs in with the new password. This
        // closes the "stolen token survives my own password change" gap. Mig 004.
        password_changed_at: now,
        updated_at: now,
      },
    });
    return { id };
  }

  // ---------------------------------------------------------------------------
  // Roles (user_role)
  // ---------------------------------------------------------------------------

  // Legacy LMS roles that don't belong in the admin portal (spec 1.2). They stay
  // in the DB (their users keep working) but are hidden from the Roles list; the
  // Phase 1 roles and any custom (NULL role_key) roles remain visible.
  private static readonly HIDDEN_LMS_ROLE_KEYS = ['student', 'teacher', 'institution', 'client'];

  async findRoles() {
    return this.prisma.user_role.findMany({
      where: {
        deleted_at: null,
        OR: [
          { role_key: null },
          { role_key: { notIn: PlatformService.HIDDEN_LMS_ROLE_KEYS } },
        ],
      },
      orderBy: { id: 'asc' },
    });
  }

  /** Port of App/User_role::add. user_role uses created_at/updated_at. */
  async createRole(dto: CreateRoleDto) {
    const now = new Date();
    return this.prisma.user_role.create({
      data: { title: dto.title ?? null, created_at: now, updated_at: now },
    });
  }

  /** Port of App/User_role::edit. 404 if missing/soft-deleted. */
  async updateRole(id: number, dto: UpdateRoleDto) {
    const existing = await this.prisma.user_role.findFirst({
      where: { id, deleted_at: null },
    });
    if (!existing) {
      throw new NotFoundException('Role not found');
    }
    const now = new Date();
    return this.prisma.user_role.update({
      where: { id },
      data: {
        ...(dto.title !== undefined ? { title: dto.title } : {}),
        updated_at: now,
      },
    });
  }

  /** Soft-delete a role (App/User_role::delete used the model's soft remove()). */
  async removeRole(id: number) {
    const existing = await this.prisma.user_role.findFirst({
      where: { id, deleted_at: null },
    });
    if (!existing) {
      throw new NotFoundException('Role not found');
    }
    const now = new Date();
    await this.prisma.user_role.update({
      where: { id },
      data: { deleted_at: now, updated_at: now },
    });
    return { id };
  }

  // ---------------------------------------------------------------------------
  // Permissions
  // ---------------------------------------------------------------------------

  async findPermissions() {
    return this.prisma.permissions.findMany({
      where: { deleted_at: null },
      orderBy: { id: 'asc' },
    });
  }

  /** Port of App/Permissions::add. permissions uses created_at/updated_at. */
  async createPermission(dto: CreatePermissionDto) {
    const now = new Date();
    return this.prisma.permissions.create({
      data: {
        title: dto.title ?? null,
        slug: dto.slug ?? null,
        created_at: now,
        updated_at: now,
      },
    });
  }

  /** Port of App/Permissions::edit. 404 if missing/soft-deleted. */
  async updatePermission(id: number, dto: UpdatePermissionDto) {
    const existing = await this.prisma.permissions.findFirst({
      where: { id, deleted_at: null },
    });
    if (!existing) {
      throw new NotFoundException('Permission not found');
    }
    const now = new Date();
    return this.prisma.permissions.update({
      where: { id },
      data: {
        ...(dto.title !== undefined ? { title: dto.title } : {}),
        ...(dto.slug !== undefined ? { slug: dto.slug } : {}),
        updated_at: now,
      },
    });
  }

  /**
   * Soft-delete a permission (App/Permissions::delete used the model's soft
   * remove()). The role_permissions guard reads slugs through this table, so we
   * flush the RBAC cache afterwards.
   */
  async removePermission(id: number) {
    const existing = await this.prisma.permissions.findFirst({
      where: { id, deleted_at: null },
    });
    if (!existing) {
      throw new NotFoundException('Permission not found');
    }
    const now = new Date();
    await this.prisma.permissions.update({
      where: { id },
      data: { deleted_at: now, updated_at: now },
    });
    PermissionsGuard.invalidateCache();
    return { id };
  }

  // ---------------------------------------------------------------------------
  // Role-permissions (Roles_permission::index — join role_permissions->permissions)
  // ---------------------------------------------------------------------------

  async findRolePermissions(roleId?: number) {
    const where = {
      deleted_at: null,
      ...(roleId !== undefined ? { role_id: roleId } : {}),
    };

    const links = await this.prisma.role_permissions.findMany({
      where,
      orderBy: { id: 'asc' },
    });

    const permissionIds = links
      .map((l) => l.permission_id)
      .filter((pid): pid is number => pid !== null && pid !== undefined);

    const permissions = permissionIds.length
      ? await this.prisma.permissions.findMany({
          where: { id: { in: permissionIds }, deleted_at: null },
        })
      : [];

    const permById = new Map(permissions.map((p) => [p.id, p]));

    return links.map((link) => ({
      id: link.id,
      role_id: link.role_id,
      permission_id: link.permission_id,
      permission:
        link.permission_id !== null && link.permission_id !== undefined
          ? (permById.get(link.permission_id) ?? null)
          : null,
    }));
  }

  /**
   * Permissions NOT yet granted to the given role. Ports
   * App/Roles_permission::get_unassigned_permissions (a LEFT JOIN where the
   * role_permissions row is null). Here: all live permissions minus the ids
   * already linked to this role.
   */
  async findUnassignedPermissions(roleId: number) {
    const links = await this.prisma.role_permissions.findMany({
      where: { role_id: roleId, deleted_at: null },
      select: { permission_id: true },
    });

    const assignedIds = links
      .map((l) => l.permission_id)
      .filter((id): id is number => id !== null && id !== undefined);

    return this.prisma.permissions.findMany({
      where: {
        deleted_at: null,
        ...(assignedIds.length ? { id: { notIn: assignedIds } } : {}),
      },
      orderBy: { id: 'asc' },
    });
  }

  /**
   * Replace a role's permission set. Ports App/Roles_permission::add, which
   * wiped the role's role_permissions rows and re-inserted one per submitted
   * permission. We delete (soft, deleted_at) the existing live rows, validate
   * the requested permission ids against live permissions, insert fresh rows
   * (role_permissions uses created_on, NOT created_at), then flush the RBAC
   * slug cache for this role so the change takes effect immediately.
   */
  async replaceRolePermissions(dto: AssignRolePermissionsDto) {
    const { role_id, permission_ids } = dto;

    const role = await this.prisma.user_role.findFirst({
      where: { id: role_id, deleted_at: null },
      select: { id: true },
    });
    if (!role) {
      throw new NotFoundException('Role not found');
    }

    // Keep only ids that map to live permissions (legacy looked each slug up in
    // a lookup table and skipped unknown ones — same defensive intent).
    const validPermissions = await this.prisma.permissions.findMany({
      where: { id: { in: permission_ids }, deleted_at: null },
      select: { id: true },
    });
    const validIds = validPermissions.map((p) => p.id);

    const now = new Date();

    // Soft-delete the role's current live links, then insert the new set.
    await this.prisma.role_permissions.updateMany({
      where: { role_id, deleted_at: null },
      data: { deleted_at: now, updated_on: now },
    });

    if (validIds.length) {
      await this.prisma.role_permissions.createMany({
        data: validIds.map((permission_id) => ({
          role_id,
          permission_id,
          created_on: now,
        })),
      });
    }

    // Newly granted/revoked slugs must take effect without a process restart.
    PermissionsGuard.invalidateCache(role_id);

    return this.findRolePermissions(role_id);
  }

  // ---------------------------------------------------------------------------
  // Settings (settings_helper — item/value rows; no soft-delete on this table)
  // ---------------------------------------------------------------------------

  async getSettings(): Promise<Record<string, string | null>> {
    const rows = await this.prisma.settings.findMany();
    return rows.reduce<Record<string, string | null>>((acc, row) => {
      if (row.item) {
        acc[row.item] = row.value ?? null;
      }
      return acc;
    }, {});
  }

  async updateSettings(
    settings: Record<string, string | number | boolean | null>,
    user?: AccessUser,
  ): Promise<Record<string, string | null>> {
    const now = new Date();

    // The payment details are what students PAY INTO, so only Admin/Super Admin
    // may change them (the legacy settings route has no permission slug). The QR
    // image is set only through the validated upload (uploadPaymentQr).
    if (SETTING_UPI_QR in settings) {
      throw new BadRequestException('Upload the UPI QR code image instead of setting it directly.');
    }
    if (SETTING_UPI_ID in settings) {
      await this.assertAdmin(user);
      const raw = settings[SETTING_UPI_ID];
      const upi = raw == null ? '' : String(raw).trim();
      if (upi && !UPI_ID_RE.test(upi)) {
        throw new BadRequestException('Enter a valid UPI ID, e.g. upcarrera@okicici.');
      }
      settings = { ...settings, [SETTING_UPI_ID]: upi || null };
    }

    // Upsert each item by `item`. The legacy table has no unique constraint declared
    // in Prisma, so look the row up by item and create/update accordingly.
    for (const [item, rawValue] of Object.entries(settings)) {
      const value = rawValue === null || rawValue === undefined ? null : String(rawValue);
      const existing = await this.prisma.settings.findFirst({ where: { item } });
      if (existing) {
        await this.prisma.settings.update({
          where: { id: existing.id },
          data: { value, updated_on: now },
        });
      } else {
        await this.prisma.settings.create({
          data: { item, value, updated_on: now },
        });
      }
    }

    return this.getSettings();
  }

  /** POST /settings/payment-qr — the UPI QR image shown in the payment email (Admin). */
  async uploadPaymentQr(
    file: UploadedFileType | undefined,
    user: AccessUser,
  ): Promise<Record<string, string | null>> {
    await this.assertAdmin(user);
    if (!file?.buffer?.length) throw new BadRequestException('Choose a QR code image.');
    if (file.size > MAX_QR_BYTES) throw new BadRequestException('The QR image must be 2MB or smaller.');
    const mime = sniffProofMime(file.buffer);
    if (mime !== 'image/png' && mime !== 'image/jpeg') {
      throw new BadRequestException('The QR code must be a PNG or JPG image.');
    }
    const path = await this.storage.save(file.buffer, 'settings', file.originalname || 'upi-qr.png');
    const previous = await this.prisma.settings.findFirst({ where: { item: SETTING_UPI_QR } });
    await this.updateSettingsRaw({ [SETTING_UPI_QR]: path });
    if (previous?.value && previous.value !== path) await this.storage.delete(previous.value);
    return this.getSettings();
  }

  private async assertAdmin(user: AccessUser | undefined): Promise<void> {
    const scope = await this.access.scopeFor(user);
    if (scope.scope !== 'all') {
      throw new ForbiddenException('Only an administrator can change the payment details.');
    }
  }

  /** Upsert raw item/value pairs (no payment-key checks — internal use only). */
  private async updateSettingsRaw(values: Record<string, string | null>): Promise<void> {
    const now = new Date();
    for (const [item, value] of Object.entries(values)) {
      const existing = await this.prisma.settings.findFirst({ where: { item } });
      if (existing) {
        await this.prisma.settings.update({ where: { id: existing.id }, data: { value, updated_on: now } });
      } else {
        await this.prisma.settings.create({ data: { item, value, updated_on: now } });
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Notifications
  // ---------------------------------------------------------------------------

  async findNotifications(userId?: number) {
    return this.prisma.notifications.findMany({
      where: {
        deleted_at: null,
        ...(userId !== undefined ? { user_id: userId } : {}),
      },
      orderBy: { id: 'desc' },
    });
  }

  // ---------------------------------------------------------------------------
  // App (public) — App/Controllers/Api/App::app_version
  // ---------------------------------------------------------------------------

  /**
   * Public mobile app version gate. Ports App::app_version, which returns the
   * three settings rows the app reads on launch. Missing rows resolve to null
   * (the settings table has no row for an item until it is first set).
   */
  async getAppVersion(): Promise<{
    ios_version: string | null;
    android_version: string | null;
    ios_register_show: string | null;
  }> {
    const settings = await this.getSettings();
    return {
      ios_version: settings.ios_version ?? null,
      android_version: settings.android_version ?? null,
      // Legacy key is `ios_register`, surfaced to the app as `ios_register_show`.
      ios_register_show: settings.ios_register ?? null,
    };
  }

  // ---------------------------------------------------------------------------
  // Self-service profile — App/Controllers/Api/User::update / ::switch_role
  // ---------------------------------------------------------------------------

  /**
   * Authenticated user updates their OWN profile. Ports User::update. The id is
   * always the JWT subject (never a body/param), so a caller can only edit their
   * own row. Only the self-editable fields are accepted (the DTO whitelists
   * name/code/phone/profile_picture).
   *
   * `email` is deliberately NOT updatable here: it is the login identifier, so a
   * self-service change is an account-integrity/takeover risk (QA S1). Email is
   * changed by admins via user management, not self-service.
   */
  async updateMe(id: number, dto: UpdateMeDto) {
    const user = await this.prisma.users.findFirst({
      where: { id, deleted_at: null },
    });
    if (!user) {
      throw new NotFoundException('User not found');
    }

    const now = new Date();
    const updated = await this.prisma.users.update({
      where: { id },
      data: {
        ...(dto.name !== undefined ? { name: dto.name } : {}),
        ...(dto.code !== undefined ? { code: dto.code } : {}),
        ...(dto.phone !== undefined ? { phone: dto.phone } : {}),
        ...(dto.profile_picture !== undefined
          ? { profile_picture: dto.profile_picture }
          : {}),
        updated_by: id,
        updated_at: now,
      },
    });
    return this.sanitizeUser(updated);
  }

  /**
   * Switch the acting user's active role. Ports User::switch_role, which wrote
   * users.current_role. That column is ABSENT from the current Prisma schema, so
   * this is a documented no-op: we simply return the (unchanged) current user.
   * TODO(prod-table): once `users.current_role` exists in schema.prisma, persist
   * `dto.current_role` here (updated_by = id, updated_at = now) and return the
   * refreshed row.
   */
  async switchRole(id: number, _dto: SwitchRoleDto) {
    const user = await this.prisma.users.findFirst({
      where: { id, deleted_at: null },
    });
    if (!user) {
      throw new NotFoundException('User not found');
    }
    return this.sanitizeUser(user);
  }
}
