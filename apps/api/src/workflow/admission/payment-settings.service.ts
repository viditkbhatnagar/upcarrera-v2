import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { ApplicantConfig } from '../../applicant/applicant-config';

/** `settings.item` keys for the payment details shown to students. */
export const SETTING_UPI_ID = 'payment_upi_id';
/** Relative upload path of the UPI QR image (uploads/<path>). */
export const SETTING_UPI_QR = 'payment_upi_qr';

export interface PaymentDetails {
  upiId: string | null;
  /** Public absolute URL of the QR image (cache-busted), or null when unset. */
  qrUrl: string | null;
  qrPath: string | null;
}

/**
 * upCarrera's UPI ID + QR code, kept in the legacy key/value `settings` table so
 * an admin can change them in System Settings without a deploy. The QR is served
 * publicly (it is meant to be shared) from GET /public/payment-qr.
 */
@Injectable()
export class PaymentSettingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ApplicantConfig,
  ) {}

  async get(): Promise<PaymentDetails> {
    const rows = await this.prisma.settings.findMany({
      where: { item: { in: [SETTING_UPI_ID, SETTING_UPI_QR] } },
    });
    const upi = rows.find((r) => r.item === SETTING_UPI_ID);
    const qr = rows.find((r) => r.item === SETTING_UPI_QR);
    const upiId = upi?.value?.trim() || null;
    const qrPath = qr?.value?.trim() || null;
    const version = qr?.updated_on ? qr.updated_on.getTime() : 0;
    return {
      upiId,
      qrPath,
      qrUrl: qrPath ? this.config.publicApiUrl(`/public/payment-qr?v=${version}`) : null,
    };
  }
}
