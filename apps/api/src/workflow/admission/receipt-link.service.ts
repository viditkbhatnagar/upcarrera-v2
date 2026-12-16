import {
  GoneException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, type applications } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { ApplicantConfig } from '../../applicant/applicant-config';
import { RECEIPT_LINK_PURPOSE } from '../../applicant/link-purpose';
import {
  RAW_TOKEN_RE,
  formatExpiry,
  generateRawToken,
  hashToken,
} from '../../applicant/link-token';
import { ProgramReferenceService } from '../../applicant/program-reference.service';
import { EmailService } from '../../integrations/email.service';
import {
  EmailTemplatesService,
  EmailTemplateKey,
} from '../../integrations/email-templates.service';
import { effectiveStage } from '../stages';

/** Receipt links an application may be issued in a rolling 24h (anti email-bomb). */
const RECEIPT_LINK_CAP_PER_24H = 10;
const DAY_MS = 24 * 60 * 60 * 1000;

export type EmailOutcome = 'sent' | 'failed' | 'no_email';

/** A receipt link that passed every check, with its application. */
export interface ResolvedReceiptLink {
  linkId: number;
  expiresAt: Date;
  application: applications;
}

/**
 * The student's "Upload Payment Receipt" link (payment-first admission flow).
 *
 * Its own lane, separate from the application-form link (purpose 'receipt'; the
 * form session refuses it, and this service refuses form tokens). Same security
 * model as the form link:
 *  - the raw 256-bit token exists only in the email (URL #fragment); the DB keeps
 *    only the SHA-256 hash;
 *  - a link is created 'pending', the email is sent, and only a CONFIRMED send
 *    activates it and revokes the previous receipt link — a failed send never
 *    leaves the student without a working link;
 *  - single use: the upload consumes it (PublicReceiptService), and it opens only
 *    while the application is in Payment Pending with no receipt already waiting;
 *  - it shows only this application's data.
 */
@Injectable()
export class ReceiptLinkService {
  private readonly logger = new Logger(ReceiptLinkService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ApplicantConfig,
    private readonly email: EmailService,
    private readonly templates: EmailTemplatesService,
    private readonly programRef: ProgramReferenceService,
  ) {}

  /**
   * Issue a fresh receipt link and email it with `key` (the payment plan, or a
   * "receipt rejected, upload again"). Never throws for an email problem — it
   * reports the outcome so the caller can tell the counsellor (the step itself
   * has already been saved) — including the 24h cap, which is reported as
   * 'failed' with the reason because the caller's step has already committed.
   */
  async issueAndEmail(
    application: applications,
    key: Extract<EmailTemplateKey, 'payment-plan' | 'receipt-rejected-student'>,
    vars: Record<string, string>,
    actorUserId: number | null,
  ): Promise<{ status: EmailOutcome; error?: string }> {
    const to = application.email?.trim();
    if (!to) return { status: 'no_email' };

    const since = new Date(Date.now() - DAY_MS);
    const recent = await this.prisma.application_magic_link.count({
      where: {
        application_id: application.application_id,
        purpose: RECEIPT_LINK_PURPOSE,
        created_at: { gte: since },
      },
    });
    if (recent >= RECEIPT_LINK_CAP_PER_24H) {
      return {
        status: 'failed',
        error: `This application has reached the limit of ${RECEIPT_LINK_CAP_PER_24H} payment emails in 24 hours. Please try again later.`,
      };
    }

    const raw = generateRawToken();
    const now = new Date();
    const expiresAt = this.config.expiresAt(now);
    const link = await this.prisma.application_magic_link.create({
      data: {
        application_id: application.application_id,
        token_hash: hashToken(raw),
        purpose: RECEIPT_LINK_PURPOSE,
        sent_to_email: to,
        email_status: 'pending',
        expires_at: expiresAt,
        created_by: actorUserId,
        created_at: now,
      },
    });

    try {
      const base = await this.programRef.emailVars(application);
      const rendered = this.templates.render(key, {
        ...base,
        ...vars,
        receipt_link: this.config.buildReceiptUrl(raw), // system URL — raw in render()
        link_expiry_date: formatExpiry(expiresAt),
      });
      await this.email.sendEmail({
        to,
        name: application.name ?? 'Applicant',
        subject: rendered.subject,
        html: rendered.html,
        saveToSentItems: false, // the token must never land in Sent Items
      });
    } catch (err) {
      await this.prisma.application_magic_link.update({
        where: { id: link.id },
        data: {
          email_status: 'failed',
          email_error: (err as Error).message.slice(0, 250),
          revoked_at: new Date(),
          revoke_reason: 'email_failed',
        },
      });
      this.logger.error(
        `Receipt link ${link.id} email failed for application ${application.application_id}: ${(err as Error).message}`,
      );
      return { status: 'failed', error: (err as Error).message };
    }

    // Confirmed send: activate this link and retire the previous receipt link(s).
    // If a concurrent send revoked this link first, or the activation fails, the
    // emailed link is dead: report 'failed' so the counsellor resends, instead
    // of claiming success.
    const confirmedAt = new Date();
    try {
      const activated = await this.prisma.$transaction(async (tx) => {
        const res = await tx.application_magic_link.updateMany({
          where: { id: link.id, email_status: 'pending', revoked_at: null },
          data: { email_status: 'sent', email_sent_at: confirmedAt },
        });
        if (res.count !== 1) return false;
        await this.revokeLive(tx, application.application_id, 'resend', actorUserId, link.id);
        return true;
      });
      if (!activated) {
        return { status: 'failed', error: 'A newer payment email replaced this one. Please resend.' };
      }
    } catch (err) {
      this.logger.error(
        `Receipt link ${link.id} activation failed for application ${application.application_id}: ${(err as Error).message}`,
      );
      return { status: 'failed', error: 'The email was sent but its link could not be activated. Please resend.' };
    }
    return { status: 'sent' };
  }

  /** Revoke every live receipt link of an application (e.g. once it is Paid). */
  async revokeLive(
    db: Prisma.TransactionClient | PrismaService,
    applicationId: number,
    reason: string,
    revokedBy: number | null,
    exceptId?: number,
  ): Promise<number> {
    const res = await db.application_magic_link.updateMany({
      where: {
        application_id: applicationId,
        purpose: RECEIPT_LINK_PURPOSE,
        revoked_at: null,
        consumed_at: null,
        ...(exceptId != null ? { id: { not: exceptId } } : {}),
      },
      data: { revoked_at: new Date(), revoke_reason: reason, revoked_by: revokedBy },
    });
    return res.count;
  }

  /**
   * Validate a raw receipt token for the public page. Distinct, data-free errors
   * (spec AW14: "a used or expired link shows a clear message and no data"):
   *   404 LINK_INVALID   unknown token, or not a receipt link
   *   410 LINK_USED      a receipt was already uploaded through it
   *   410 LINK_REPLACED  a newer payment email was sent
   *   410 LINK_EXPIRED   past its expiry / revoked
   *   410 NOT_AWAITING   the application is no longer waiting for a payment
   */
  async resolve(rawToken: string | undefined | null): Promise<ResolvedReceiptLink> {
    if (!rawToken || !RAW_TOKEN_RE.test(rawToken)) {
      throw new NotFoundException({ message: 'This link is not valid.', code: 'LINK_INVALID' });
    }
    const link = await this.prisma.application_magic_link.findUnique({
      where: { token_hash: hashToken(rawToken) },
    });
    if (!link || link.purpose !== RECEIPT_LINK_PURPOSE || link.email_status !== 'sent') {
      throw new NotFoundException({ message: 'This link is not valid.', code: 'LINK_INVALID' });
    }
    if (link.consumed_at != null) {
      throw new GoneException({
        message: 'Your receipt has already been uploaded through this link. Our finance team is verifying it.',
        code: 'LINK_USED',
      });
    }
    if (link.revoked_at != null) {
      const replaced = link.revoke_reason === 'resend';
      throw new GoneException({
        message: replaced
          ? 'A newer payment email was sent to you. Please use the link in the most recent one.'
          : 'This link is no longer active. Please contact your counsellor.',
        code: replaced ? 'LINK_REPLACED' : 'LINK_EXPIRED',
      });
    }
    if (link.expires_at.getTime() <= Date.now()) {
      throw new GoneException({
        message: 'This link has expired. Please ask your counsellor to send it again.',
        code: 'LINK_EXPIRED',
      });
    }
    const application = await this.prisma.applications.findFirst({
      where: { application_id: link.application_id, deleted_at: null },
    });
    if (!application || effectiveStage(application) !== 'fee_pending' || application.hold_at != null) {
      throw new GoneException({
        message: 'This application is not waiting for a payment receipt. Please contact your counsellor.',
        code: 'NOT_AWAITING',
      });
    }
    return { linkId: link.id, expiresAt: link.expires_at, application };
  }

  /** Best-effort student email (receipt received, payment confirmed). Never throws. */
  async sendStudentEmail(
    application: applications,
    key: Extract<EmailTemplateKey, 'receipt-received' | 'payment-verified-student'>,
    vars: Record<string, string>,
  ): Promise<EmailOutcome> {
    const to = application.email?.trim();
    if (!to) return 'no_email';
    try {
      const base = await this.programRef.emailVars(application);
      const rendered = this.templates.render(key, { ...base, ...vars });
      await this.email.sendEmail({
        to,
        name: application.name ?? 'Applicant',
        subject: rendered.subject,
        html: rendered.html,
      });
      return 'sent';
    } catch (err) {
      this.logger.warn(
        `Student email ${key} failed for application ${application.application_id}: ${(err as Error).message}`,
      );
      return 'failed';
    }
  }
}
