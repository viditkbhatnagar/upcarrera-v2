import {
  BadRequestException,
  ConflictException,
  GoneException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createReadStream, type ReadStream } from 'node:fs';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../files/storage.service';
import { contentTypeFor } from '../files/content-type';
import type { UploadedFileType } from '../files/uploaded-file.type';
import { StageEngineService } from '../workflow/stage-engine.service';
import { AuditService } from '../workflow/audit.service';
import { effectiveStage, normalizeTxnRef } from '../workflow/stages';
import { validateProof } from '../workflow/proof-file';
import { dateOnly, istTodayIso } from '../workflow/ist-date';
import { formatInr } from '../workflow/email-vars';
import { ReceiptLinkService } from '../workflow/admission/receipt-link.service';
import { PaymentSettingsService } from '../workflow/admission/payment-settings.service';
import {
  AdmissionNotifyService,
  FINANCE_ROLES,
  OPERATIONS_ROLES,
} from '../workflow/admission/admission-notify.service';
import { ProgramReferenceService } from './program-reference.service';
import { UploadReceiptDto } from './dto/public-receipt.dto';

/** Same folder as counsellor-recorded proofs (Finance streams both the same way). */
const PROOF_SUBDIR = 'application_payments';

/**
 * The student's "Upload Payment Receipt" page (spec stage 2, AW04): reached from
 * the payment-plan email with no login. It shows ONLY this application's plan and
 * how to pay, and accepts one receipt (PDF/JPG/PNG + amount, date, reference).
 *
 * A receipt never moves the stage: the application stays in Payment Pending
 * ("Receipt submitted – awaiting verification") until Finance verifies it; the
 * counsellor, Finance and Operations are notified.
 */
@Injectable()
export class PublicReceiptService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly receiptLinks: ReceiptLinkService,
    private readonly storage: StorageService,
    private readonly stageEngine: StageEngineService,
    private readonly audit: AuditService,
    private readonly notifier: AdmissionNotifyService,
    private readonly settings: PaymentSettingsService,
    private readonly programRef: ProgramReferenceService,
  ) {}

  /** GET — what the page shows: this application's plan, how to pay, who to call. */
  async summary(rawToken: string | undefined) {
    const { application, expiresAt } = await this.receiptLinks.resolve(rawToken);
    const [program, counsellor, payment, plan] = await Promise.all([
      this.programRef.resolveProgram(application),
      this.programRef.resolveCounsellor(application),
      this.settings.get(),
      this.prisma.application_payment_plan.findUnique({
        where: { application_id: application.application_id },
      }),
    ]);
    const items = plan
      ? await this.prisma.application_payment_plan_item.findMany({
          where: { plan_id: plan.id },
          orderBy: { seq: 'asc' },
        })
      : [];
    const firstName = (application.name ?? '').trim().split(/\s+/)[0] || null;
    return {
      application_id: this.programRef.displayId(application),
      first_name: firstName,
      university: program.university,
      course: program.course,
      intake: program.intake,
      counsellor: { name: counsellor.name, phone: counsellor.phone, email: counsellor.email },
      plan: plan
        ? {
            plan_type: plan.plan_type,
            amount_now: Number(plan.amount_now),
            total_amount: plan.total_amount == null ? null : Number(plan.total_amount),
            lender_name: plan.lender_name,
            loan_reference: plan.loan_reference,
            loan_amount: plan.loan_amount == null ? null : Number(plan.loan_amount),
            loan_status: plan.loan_status,
            items: items.map((i) => ({
              label: i.label,
              amount: Number(i.amount),
              due_date: i.due_date ? i.due_date.toISOString().slice(0, 10) : null,
            })),
          }
        : null,
      upi_id: payment.upiId,
      qr_url: payment.qrUrl,
      link_expires_at: expiresAt.toISOString(),
    };
  }

  /** POST — the student uploads the receipt. Single use. */
  async upload(dto: UploadReceiptDto, file: UploadedFileType | undefined, ip: string | null) {
    const { mime } = validateProof(file);
    const proof = file as UploadedFileType;
    const { linkId, application } = await this.receiptLinks.resolve(dto.token);

    const paidOn = new Date(`${dto.paid_on}T00:00:00.000Z`);
    if (Number.isNaN(paidOn.getTime()) || paidOn.toISOString().slice(0, 10) !== dto.paid_on) {
      throw new BadRequestException('Enter a valid payment date.');
    }
    if (dateOnly(dto.paid_on) > istTodayIso()) {
      throw new BadRequestException('The payment date cannot be in the future.');
    }
    const txnRef = dto.txn_ref.trim();
    const txnNorm = normalizeTxnRef(txnRef);
    if (!txnNorm) {
      throw new BadRequestException('Enter the payment reference number.');
    }

    const proofPath = await this.storage.save(proof.buffer, PROOF_SUBDIR, proof.originalname);
    const now = new Date();
    const applicationId = application.application_id;
    const owner = application.pipeline_user ?? application.created_by ?? 0;

    let payment: { id: number };
    try {
      payment = await this.prisma.$transaction(async (tx) => {
        // Lock the application so a double submit, or a counsellor recording at the
        // same moment, serialises here.
        await tx.$queryRaw(
          Prisma.sql`SELECT application_id FROM applications WHERE application_id = ${applicationId} FOR UPDATE`,
        );
        const fresh = await tx.applications.findFirst({
          where: { application_id: applicationId, deleted_at: null },
        });
        if (!fresh || effectiveStage(fresh) !== 'fee_pending' || fresh.hold_at != null) {
          throw new GoneException({
            message: 'This application is not waiting for a payment receipt. Please contact your counsellor.',
            code: 'NOT_AWAITING',
          });
        }
        const waiting = await tx.application_payment.count({
          where: { application_id: applicationId, status: 'pending', deleted_at: null },
        });
        if (waiting > 0) {
          throw new ConflictException({
            message: 'A receipt for this application is already being verified by our finance team.',
            code: 'RECEIPT_PENDING',
          });
        }
        // Single use: consume the link in the same transaction as the receipt.
        const consumed = await tx.application_magic_link.updateMany({
          where: { id: linkId, consumed_at: null, revoked_at: null, email_status: 'sent' },
          data: { consumed_at: now, last_ip: ip },
        });
        if (consumed.count !== 1) {
          throw new GoneException({
            message: 'Your receipt has already been uploaded through this link.',
            code: 'LINK_USED',
          });
        }

        const created = await tx.application_payment.create({
          data: {
            application_id: applicationId,
            fee_kind: 'registration',
            amount: dto.amount,
            paid_to: 'upcarrera',
            payment_mode: 'upi',
            txn_ref: txnRef,
            txn_ref_norm: txnNorm,
            txn_ref_active: txnNorm,
            paid_on: new Date(dto.paid_on),
            proof_path: proofPath,
            proof_mime: mime,
            proof_size: proof.size ?? null,
            proof_original_name: proof.originalname ?? null,
            status: 'pending',
            entered_by: owner,
            entered_at: now,
            uploaded_by_type: 'student',
            source_link_id: linkId,
          },
          select: { id: true },
        });

        const actor = { userId: null, roleId: null, actorType: 'applicant', ip };
        await this.stageEngine.logStageEvent(tx, {
          applicationId,
          event: 'payment_recorded',
          fromStage: 'fee_pending',
          toStage: 'fee_pending',
          actor,
          refTable: 'application_payment',
          refId: created.id,
        });
        await this.audit.record(tx, {
          action: 'payment_entry',
          entity: 'application_payment',
          entityId: created.id,
          applicationId,
          field: 'amount',
          newValue: dto.amount,
          actorId: null,
          actorType: 'applicant',
          ip,
          context: { uploaded_by: 'student', txn_ref: txnRef },
        });
        return created;
      });
    } catch (err) {
      await this.storage.delete(proofPath); // a refused receipt leaves no file behind
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new ConflictException({
          message: 'This payment reference number has already been used. Please check it and try again.',
          code: 'DUPLICATE_REFERENCE',
        });
      }
      throw err;
    }

    await this.notifier.notify(application, {
      title: 'Receipt submitted – awaiting verification',
      message: `The student uploaded a payment receipt of ${formatInr(dto.amount)} (ref ${txnRef}).`,
      counsellor: true,
      roles: [...FINANCE_ROLES, ...OPERATIONS_ROLES],
    });
    await this.receiptLinks.sendStudentEmail(application, 'receipt-received', {
      amount: formatInr(dto.amount),
      payment_reference: txnRef,
    });

    return { received: true, payment_id: payment.id, amount: dto.amount, reference: txnRef };
  }

  /** GET /public/payment-qr — the configured UPI QR image (meant to be shared). */
  async qrImage(): Promise<{ stream: ReadStream; contentType: string }> {
    const { qrPath } = await this.settings.get();
    if (!qrPath) throw new NotFoundException('No payment QR code is configured.');
    const absolute = await this.storage.resolveAbsolute(qrPath);
    return { stream: createReadStream(absolute), contentType: contentTypeFor(qrPath) };
  }
}
