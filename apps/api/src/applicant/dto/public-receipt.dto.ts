import { Type } from 'class-transformer';
import { IsNumber, IsString, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';

/**
 * POST /public/payment-receipt (multipart) — the student's receipt. The spec asks
 * for the receipt file (PDF/JPG/PNG, validated by content in validateProof) with
 * the amount, the payment date and the reference number.
 */
export class UploadReceiptDto {
  /** The raw link token from the email (#t=...). */
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{43}$/, { message: 'This link is not valid.' })
  token!: string;

  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 }, { message: 'Enter the amount you paid.' })
  @Min(1, { message: 'Enter the amount you paid.' })
  @Max(10_000_000, { message: 'Enter the amount you paid.' })
  amount!: number;

  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'Enter the payment date.' })
  paid_on!: string;

  @IsString()
  @MinLength(3, { message: 'Enter the payment reference number.' })
  @MaxLength(100)
  txn_ref!: string;
}
