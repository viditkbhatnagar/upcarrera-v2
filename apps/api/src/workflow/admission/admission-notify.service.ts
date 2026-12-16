import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { RoleRegistryService, RoleKey } from '../role-registry.service';

/** The application fields a notification needs to address and describe it. */
export interface NotifyApp {
  application_id: number;
  custom_application_id: string | null;
  name: string | null;
  pipeline_user: number | null;
  created_by: number | null;
}

export interface NotifyEvent {
  title: string;
  message: string;
  /** Notify the application's counsellor (pipeline_user, else created_by). */
  counsellor: boolean;
  /** Notify every active user holding one of these roles. */
  roles: readonly RoleKey[];
}

/**
 * The admission-flow bell notifications (developer note, 16 Dec 2026):
 *
 *   Event                                   Counsellor  Finance  Operations
 *   Receipt uploaded (student or counsellor)    yes       yes       yes
 *   Payment verified                            yes        -        yes
 *   Payment rejected                            yes        -        yes
 *   Application form submitted by student       yes        -        yes
 *   Counsellor confirmed (Verification Pending)  -         -        yes
 *   Enrolled or Rejected                        yes        -         -
 *
 * ONE ROW PER RECIPIENT USER, deliberately. In the notifications table a row with
 * user_id 0 is a BROADCAST to everyone, and "mark read" soft-deletes the row — so a
 * shared role row would either leak to all users or vanish for a whole team when
 * one person dismissed it.
 *
 * Best-effort: a notification can never fail or roll back the workflow step it
 * reports (the step already committed); failures are logged.
 */
@Injectable()
export class AdmissionNotifyService {
  private readonly logger = new Logger(AdmissionNotifyService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly roles: RoleRegistryService,
  ) {}

  async notify(app: NotifyApp, event: NotifyEvent): Promise<void> {
    try {
      const recipients = new Set<number>();
      if (event.counsellor) {
        const owner = app.pipeline_user ?? app.created_by;
        if (owner != null && owner > 0) recipients.add(owner);
      }
      const roleIds = event.roles
        .map((k) => this.roles.idFor(k))
        .filter((id): id is number => id != null);
      if (roleIds.length) {
        const users = await this.prisma.users.findMany({
          where: { role_id: { in: roleIds }, status: 1, deleted_at: null },
          select: { id: true },
        });
        for (const u of users) recipients.add(u.id);
      }
      if (recipients.size === 0) return;

      const ref = app.custom_application_id?.trim() || `APP-${app.application_id}`;
      const who = app.name?.trim() || 'Applicant';
      const now = new Date();
      await this.prisma.notifications.createMany({
        data: [...recipients].map((userId) => ({
          title: event.title,
          description: `${who} (${ref}): ${event.message}`,
          user_id: userId,
          role_id: null,
          created_at: now,
        })),
      });
    } catch (err) {
      this.logger.error(
        `Notification "${event.title}" for application ${app.application_id} failed: ${(err as Error).message}`,
      );
    }
  }
}

/** Role groups used by the admission notifications. */
export const FINANCE_ROLES: readonly RoleKey[] = ['accounts'];
/**
 * Operations / Admission team. Student Affairs is included while it still does
 * verification during the hand-over (stages.ts OWNER_ROLES).
 */
export const OPERATIONS_ROLES: readonly RoleKey[] = ['operations', 'student_affairs'];
