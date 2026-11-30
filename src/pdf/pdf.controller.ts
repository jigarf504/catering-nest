import { Controller, Get, Param, Res } from '@nestjs/common';
import type { Response } from 'express';
import { PdfService } from './pdf.service';

@Controller('api/documents')
export class PdfController {
  constructor(private readonly pdf: PdfService) {}

  @Get('orders/:id/pdf')
  async downloadOrder(@Param('id') id: string, @Res() response: Response) {
    const { buffer, filename } = await this.pdf.generateOrderPdf(id);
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
