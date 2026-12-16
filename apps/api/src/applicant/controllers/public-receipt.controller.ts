import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Ip,
  Post,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { Public } from '../../common/decorators/public.decorator';
import { ResponseMessage } from '../../common/decorators/response-message.decorator';
import type { UploadedFileType } from '../../files/uploaded-file.type';
import { ApplicantThrottlerGuard } from '../throttler/applicant-throttler.guard';
import { THROTTLE_READ, THROTTLE_SUBMIT } from '../throttler/applicant-throttle';
import { PublicReceiptService } from '../public-receipt.service';
import { UploadReceiptDto } from '../dto/public-receipt.dto';

const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
/** Read requests carry the token in this header, never in the URL. */
const RECEIPT_TOKEN_HEADER = 'x-receipt-token';

const strictPipe = new ValidationPipe({
  whitelist: true,
  forbidNonWhitelisted: true,
  transform: true,
});

/**
 * The student's no-login "Upload Payment Receipt" page (payment-first admission
 * flow). Throttled per IP. Every error is data-free (spec AW14).
 */
@Public()
@Controller('public')
@UseGuards(ApplicantThrottlerGuard)
export class PublicReceiptController {
  constructor(private readonly receipts: PublicReceiptService) {}

  @Get('payment-receipt')
  @Throttle(THROTTLE_READ)
  @ResponseMessage('Payment details fetched')
  summary(@Headers(RECEIPT_TOKEN_HEADER) token: string | undefined) {
    return this.receipts.summary(token);
  }

  @Post('payment-receipt')
  @HttpCode(201)
  @Throttle(THROTTLE_SUBMIT)
  @UsePipes(strictPipe)
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: MAX_UPLOAD_BYTES, files: 1, fields: 6 } }),
  )
  @ResponseMessage('Receipt received')
  upload(
    @Body() dto: UploadReceiptDto,
    @UploadedFile() file: UploadedFileType,
    @Ip() ip: string,
  ) {
    return this.receipts.upload(dto, file, ip ?? null);
  }

  /** The configured UPI QR image, embedded in the payment email and the page. */
  @Get('payment-qr')
  @Throttle(THROTTLE_READ)
  async qr(@Res() res: Response) {
    const { stream, contentType } = await this.receipts.qrImage();
    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    // A file removed between resolve and read must end this response, never crash
    // the process (this route is public).
    stream.on('error', () => {
      if (!res.headersSent) res.status(404).end();
      else res.destroy();
    });
    stream.pipe(res);
  }
}
