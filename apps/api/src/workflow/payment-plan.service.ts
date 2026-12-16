import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { applications } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { RecordAccessService, AccessUser } from './record-access.service';
import { StageEngineService, StageActor } from './stage-engine.service';
import { effectiveStage } from './stages';
import { SavePaymentPlanDto } from './dto/payment-plan.dto';
import { ReceiptLinkService, EmailOutcome } from './admission/receipt-link.service';
import { PaymentSettingsService } from './admission/payment-settings.service';
import { buildPlanHtml, buildUpiHtml } from './admission/payment-email-fragments';

/** The plan as the API returns it (numbers, ISO dates). */
export interface PaymentPlanView {
  id: number;
  application_id: number;
  plan_type: string;
  amount_now: number;
  total_amount: number | null;
  lender_name: string | null;
  loan_reference: string | null;
  loan_amount: number | null;
  loan_status: string | null;
  loan_notes: string | null;
  sent_at: string | null;
  send_count: number;
  items: { seq: number; label: string; kind: string; amount: number; due_date: string | null }[];
}

const num = (v: unknown): number | null => (v == null ? null : Number(v));
const isoDate = (d: Date | null): string | null => (d ? d.toISOString().slice(0, 10) : null);

/**
 * The counsellor's payment plan (spec stage 2). Generate Payment Plan on a Lead
 * opens the builder; Save & Send saves the plan, emails the student (with the
 * UPI ID, QR code and an Upload Payment Receipt button) and moves the lead to
 * Payment Pending. While Payment Pending the counsellor can still edit and resend.
 */
@Injectable()
export class PaymentPlanService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: RecordAccessService,
    private readonly stageEngine: StageEngineService,
    private readonly receiptLinks: ReceiptLinkService,
    private readonly settings: PaymentSettingsService,
  ) {}

  async get(applicationId: number): Promise<PaymentPlanView | null> {
    const plan = await this.prisma.application_payment_plan.findUnique({
      where: { application_id: applicationId },
    });
    if (!plan) return null;
    const items = await this.prisma.application_payment_plan_item.findMany({
      where: { plan_id: plan.id },
      orderBy: { seq: 'asc' },
    });
    return {
      id: plan.id,
      application_id: plan.application_id,
      plan_type: plan.plan_type,
      amount_now: Number(plan.amount_now),
      total_amount: num(plan.total_amount),
      lender_name: plan.lender_name,
      loan_reference: plan.loan_reference,
      loan_amount: num(plan.loan_amount),
      loan_status: plan.loan_status,
      loan_notes: plan.loan_notes,
      sent_at: plan.sent_at?.toISOString() ?? null,
      send_count: plan.send_count,
      items: items.map((i) => ({
        seq: i.seq,
        label: i.label,
        kind: i.kind,
        amount: Number(i.amount),
        due_date: isoDate(i.due_date),
      })),
    };
  }

  /** Save & Send (Lead -> Payment Pending), or edit + resend while Payment Pending. */
  async saveAndSend(
    applicationId: number,
    dto: SavePaymentPlanDto,
    user: AccessUser,
  ): Promise<{ plan: PaymentPlanView; stage: string; email_status: EmailOutcome; email_error?: string }> {
    const application = await this.load(applicationId);
    if (application.hold_at != null) {
      throw new ConflictException('Resume the application before acting on it.');
    }
    const stage = effectiveStage(application);
    const action = stage === 'lead_added' ? 'send_plan' : 'resend_plan';
    const scope = await this.access.assertAction(user, application, action);
    const items = this.validate(dto);

    const actor: StageActor = {
      userId: Number(user.userId ?? user.id),
      roleId: scope.roleId,
      onBehalf: scope.scope === 'all',
    };
    const now = new Date();
    const total =
      dto.plan_type === 'instalment' ? items.reduce((sum, i) => sum + i.amount, 0) : null;
    const loan = dto.plan_type === 'loan' ? dto.loan! : null;
    const planData = {
      plan_type: dto.plan_type,
      amount_now: dto.amount_now,
      total_amount: total,
      lender_name: loan?.lender_name.trim() ?? null,
      loan_reference: loan?.loan_reference?.trim() || null,
      loan_amount: loan?.loan_amount ?? null,
      loan_status: loan?.loan_status?.trim() || null,
      loan_notes: loan?.loan_notes?.trim() || null,
      updated_by: actor.userId,
      updated_at: now,
    };

    const planId = await this.prisma.$transaction(async (tx) => {
      const plan = await tx.application_payment_plan.upsert({
        where: { application_id: applicationId },
        create: { application_id: applicationId, ...planData, created_by: actor.userId, created_at: now },
        update: planData,
      });
      await tx.application_payment_plan_item.deleteMany({ where: { plan_id: plan.id } });
      if (items.length) {
        await tx.application_payment_plan_item.createMany({
          data: items.map((i, idx) => ({
            plan_id: plan.id,
            seq: idx + 1,
            label: i.label.trim(),
            kind: i.kind,
            amount: i.amount,
            due_date: i.due_date ? new Date(`${i.due_date.slice(0, 10)}T00:00:00.000Z`) : null,
            created_at: now,
          })),
        });
      }
      if (action === 'send_plan') {
        await this.stageEngine.transition(tx, application, 'send_plan', actor, {
          refTable: 'application_payment_plan',
          refId: plan.id,
        });
      } else {
        await this.stageEngine.logStageEvent(tx, {
          applicationId,
          event: 'payment_plan_resent',
          fromStage: 'fee_pending',
          toStage: 'fee_pending',
          actor,
          refTable: 'application_payment_plan',
          refId: plan.id,
        });
      }
      return plan.id;
    });

    // Email AFTER the commit: the plan and the stage move stand even if the mail
    // server is down; the counsellor is told so and can resend.
    const view = (await this.get(applicationId))!;
    const payment = await this.settings.get();
    const email = await this.receiptLinks.issueAndEmail(
      application,
      'payment-plan',
      {
        plan_html: buildPlanHtml(
          {
            plan_type: view.plan_type,
            amount_now: view.amount_now,
            lender_name: view.lender_name,
            loan_reference: view.loan_reference,
            loan_amount: view.loan_amount,
            loan_status: view.loan_status,
            loan_notes: view.loan_notes,
          },
          view.items.map((i) => ({
            label: i.label,
            amount: i.amount,
            due_date: i.due_date ? new Date(`${i.due_date}T00:00:00.000Z`) : null,
          })),
        ),
        upi_html: buildUpiHtml(payment.upiId, payment.qrUrl),
      },
      actor.userId,
    );
    if (email.status === 'sent') {
      await this.prisma.application_payment_plan.update({
        where: { id: planId },
        data: { sent_at: new Date(), send_count: { increment: 1 } },
      });
    }

    return {
      plan: (await this.get(applicationId))!,
      stage: 'fee_pending',
      email_status: email.status,
      ...(email.error ? { email_error: email.error } : {}),
    };
  }

  private validate(dto: SavePaymentPlanDto) {
    if (dto.plan_type === 'instalment') {
      const items = dto.items ?? [];
      if (items.length === 0) {
        throw new BadRequestException('Add at least one instalment (including the registration fee).');
      }
      return items;
    }
    if (!dto.loan?.lender_name?.trim()) {
      throw new BadRequestException('Enter the lender name for a third-party loan.');
    }
    return [];
  }

  private async load(applicationId: number): Promise<applications> {
    const application = await this.prisma.applications.findFirst({
      where: { application_id: applicationId, deleted_at: null },
    });
    if (!application) throw new NotFoundException('Application not found!');
    return application;
  }
}
