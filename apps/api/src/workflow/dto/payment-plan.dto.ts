import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsDateString,
  IsIn,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

export const PLAN_TYPES = ['instalment', 'loan'] as const;
export const PLAN_ITEM_KINDS = ['registration', 'instalment'] as const;

/** One line of an instalment plan: the registration fee or an instalment. */
export class PaymentPlanItemDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  label!: string;

  @IsIn(PLAN_ITEM_KINDS)
  kind!: (typeof PLAN_ITEM_KINDS)[number];

  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(1)
  amount!: number;

  @IsOptional()
  @IsDateString()
  due_date?: string;
}

/** A loan from a third party (the spec's "Loan from a third party" option). */
export class PaymentPlanLoanDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  lender_name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  loan_reference?: string;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  loan_amount?: number;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  loan_status?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  loan_notes?: string;
}

/**
 * PUT /applications/:id/payment-plan — Save & Send. An instalment plan needs at
 * least one line (each with an amount; due dates optional for the line paid now);
 * a loan needs the lender. Both carry the amount the student pays NOW (the
 * registration fee), which the email and the receipt page show.
 */
export class SavePaymentPlanDto {
  @IsIn(PLAN_TYPES)
  plan_type!: (typeof PLAN_TYPES)[number];

  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(1)
  amount_now!: number;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(24)
  @ValidateNested({ each: true })
  @Type(() => PaymentPlanItemDto)
  items?: PaymentPlanItemDto[];

  @IsOptional()
  @ValidateNested()
  @Type(() => PaymentPlanLoanDto)
  loan?: PaymentPlanLoanDto;
}
