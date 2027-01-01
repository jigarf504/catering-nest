import { BadRequestException, Controller, Get, Param, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { PdfService } from './pdf.service';

@Controller('api/documents')
export class PdfController {
  constructor(private readonly pdf: PdfService) {}

  @Get('orders/:id/pdf')
  async downloadOrder(@Param('id') id: string, @Query('prices') prices: string | undefined, @Res() response: Response) {
    if (prices !== undefined && !['include', 'omit'].includes(prices)) {
      throw new BadRequestException('Invalid PDF price option');
    }
    const { buffer, filename } = await this.pdf.generateOrderPdf(id, prices === 'omit');
    response.set({
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Content-Length': String(buffer.length),
      'Cache-Control': 'private, no-store',
    });
    response.send(buffer);
  }

  @Get('menus/:id/pdf')
  async downloadMenu(@Param('id') id: string, @Res() response: Response) {
    const { buffer, filename } = await this.pdf.generateMenuPdf(id);
    response.set({
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Content-Length': String(buffer.length),
      'Cache-Control': 'private, no-store',
    });
    response.send(buffer);
  }
}
