import { escapeHtml } from '../../common/html-escape';
import { formatInr } from '../email-vars';

/**
 * Server-built HTML fragments for the payment-plan email. They are rendered RAW
 * (template keys ending in `_html`, see EmailTemplatesService), so EVERY value
 * that a counsellor typed or that comes from settings is passed through
 * escapeHtml here — this file is the only producer of `_html` values.
 */

export interface PlanForEmail {
  plan_type: string;
  amount_now: unknown;
  lender_name: string | null;
  loan_reference: string | null;
  loan_amount: unknown;
  loan_status: string | null;
  loan_notes: string | null;
}

export interface PlanItemForEmail {
  label: string;
  amount: unknown;
  due_date: Date | null;
}

/**
 * These fragments are injected into the payment-plan template, so they carry that template's
 * design tokens (2026 design system) rather than a style of their own — otherwise the one
 * email arrives half in the new look and half in the old.
 */
const FONT = "Geist,-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const CELL = `padding:11px 0; font-family:${FONT}; font-size:13px; line-height:20px; color:#1A0B2E; border-bottom:1px solid #ECE6F3;`;
const HEAD = `padding:8px 0; font-family:${FONT}; font-size:11px; font-weight:800; letter-spacing:1.4px; text-transform:uppercase; color:#6B6478; border-bottom:1px solid #ECE6F3;`;

function dueLabel(d: Date | null): string {
  if (!d) return '—';
  return new Intl.DateTimeFormat('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(d);
}

function row(label: string, value: string): string {
  return `<tr><td style="${CELL} color:#6E5F80; width:45%;">${escapeHtml(label)}</td><td style="${CELL} font-weight:bold;">${escapeHtml(value)}</td></tr>`;
}

/** The plan table (instalments, or the loan details) + the amount to pay now. */
export function buildPlanHtml(plan: PlanForEmail, items: readonly PlanItemForEmail[]): string {
  let body: string;
  if (plan.plan_type === 'loan') {
    body =
      `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">` +
      row('Payment type', 'Loan from a third party') +
      row('Lender', plan.lender_name ?? '—') +
      (plan.loan_reference ? row('Loan reference', plan.loan_reference) : '') +
      (plan.loan_amount != null ? row('Loan amount', formatInr(plan.loan_amount)) : '') +
      (plan.loan_status ? row('Loan status', plan.loan_status) : '') +
      (plan.loan_notes ? row('Notes', plan.loan_notes) : '') +
      `</table>`;
  } else {
    const lines = items
      .map(
        (i) =>
          `<tr><td style="${CELL}">${escapeHtml(i.label)}</td><td style="${CELL} color:#6E5F80;">${escapeHtml(
            dueLabel(i.due_date),
          )}</td><td align="right" style="${CELL} font-weight:bold;">${escapeHtml(formatInr(i.amount))}</td></tr>`,
      )
      .join('');
    body =
      `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">` +
      `<tr><td style="${HEAD}">Instalment</td><td style="${HEAD}">Due date</td><td align="right" style="${HEAD}">Amount</td></tr>` +
      lines +
      `</table>`;
  }
  const payNow =
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:16px; background:#F7F0FE; border:1px solid #E6D3FB; border-radius:16px;">` +
    `<tr><td style="padding:16px 20px; font-family:${FONT}; font-size:13px; font-weight:700; color:#6B6478;">Amount to pay now</td>` +
    `<td align="right" style="padding:16px 20px; font-family:${FONT}; font-size:22px; font-weight:800; letter-spacing:-0.4px; color:#470080;">${escapeHtml(
      formatInr(plan.amount_now),
    )}</td></tr></table>`;
  return (
    `<p style="margin:0 0 10px 0; font-family:${FONT}; font-size:11px; font-weight:800; letter-spacing:1.4px; text-transform:uppercase; color:#6B6478;">Your payment plan</p>` +
    body +
    payNow
  );
}

/**
 * The "how to pay" block: UPI ID and QR code from the CRM settings. Empty (the
 * email still goes) until an admin fills them in under System Settings.
 */
export function buildUpiHtml(upiId: string | null, qrUrl: string | null): string {
  if (!upiId && !qrUrl) return '';
  const id = upiId
    ? `<p style="margin:0 0 12px 0; font-family:${FONT}; font-size:14px; line-height:22px; color:#1A0B2E;">Pay by UPI to <strong style="font-size:16px; color:#470080;">${escapeHtml(
        upiId,
      )}</strong></p>`
    : '';
  const qr = qrUrl
    ? `<img src="${escapeHtml(qrUrl)}" width="180" height="180" alt="UPI QR code" style="display:block; width:180px; height:180px; border:1px solid #ECE6F3; border-radius:12px;">`
    : '';
  return (
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:20px; background:#FFFFFF; border:1px solid #ECE6F3; border-radius:16px;">` +
    `<tr><td style="padding:16px 20px;"><p style="margin:0 0 10px 0; font-family:${FONT}; font-size:11px; font-weight:800; letter-spacing:1.4px; text-transform:uppercase; color:#6B6478;">How to pay</p>${id}${qr}</td></tr></table>`
  );
}
