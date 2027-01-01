
import {
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
  Logger,
} from '@nestjs/common';

import Handlebars from 'handlebars';

import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { PrismaService } from '../prisma/prisma.service';

type PuppeteerClient = typeof import('puppeteer-core')['default'];
type ChromiumClient = typeof import('@sparticuz/chromium')['default'];

interface PdfRuntime {
  puppeteer: PuppeteerClient;
  chromium: ChromiumClient;
}

// Keep native ESM loading while statically resolving packages for Vercel tracing.
const loadPdfRuntime = new Function(
  'puppeteerPath',
  'chromiumPath',
  `
  return Promise.all([
    import(puppeteerPath),
    import(chromiumPath)
  ]).then(([puppeteerModule, chromiumModule]) => ({
    puppeteer: puppeteerModule.default,
    chromium: chromiumModule.default
  }));
  `,
) as (
  puppeteerPath: string,
  chromiumPath: string,
) => Promise<PdfRuntime>;

@Injectable()
export class PdfService {
  private readonly logger = new Logger(PdfService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Generate order / quotation PDF.
   */
  async generateOrderPdf(id: string, hidePrices = false) {
    this.validateId(id);

    const order = await this.prisma.order.findUnique({
      where: { id },
      include: {
        customer: true,
        items: true,
      },
    });

    if (!order) {
      throw new NotFoundException(`Order "${id}" not found`);
    }

    const isQuotation = order.order_type === 'quotation';
    const title = isQuotation ? 'Quotation' : 'Order';

    const totalPaid =
      Number(order.paidAmount || 0) +
      Number(order.advanceAmount || 0);

    const html = await this.renderTemplate(
      'invoice.template.html',
      {
        title,
        hidePrices,
        invoiceNumber: order.invoiceNumber,
        status: order.status,

        documentDate: this.date(
          order.order_date || order.createdAt,
        ),

        customerName:
          order.customer?.name ||
          order.customerName ||
          '—',

        customerPhone:
          order.mobile ||
          order.customer?.mobile_number ||
          '',

        customerPhone2:
          order.mobile2 ||
          order.customer?.mobile_number_2 ||
          '',

        customerAddress:
          order.address ||
          order.customer?.address ||
          '',

        notes: order.notes || '',

        items: order.items.map((item, index) => ({
          lineNumber: String(index + 1).padStart(2, '0'),
          description: item.description,
          qty: item.qty,
          rate: this.money(item.rate),
          amount: this.money(item.amount),
        })),
        totalQty: order.items.reduce((sum, item) => sum + Number(item.qty || 0), 0),

        subTotal: this.money(order.subTotal),
        total: this.money(order.totalAmount),

        advance: this.money(order.advanceAmount),
        paid: this.money(order.paidAmount),

        balance: this.money(
          Number(order.totalAmount) - totalPaid,
        ),

      },
    );

    return {
      buffer: await this.renderPdf(html),

      filename: `${this.safeFilename(
        isQuotation ? 'quotation' : 'order',
        order.invoiceNumber,
      )}${hidePrices ? '-without-prices' : ''}.pdf`,
    };
  }

  /**
   * Generate event menu PDF.
   */
  async generateMenuPdf(id: string) {
    this.validateId(id);

    const menu = await this.prisma.menu.findUnique({
      where: { id },
      include: {
        menu_items: true,
      },
    });

    if (!menu) {
      throw new NotFoundException(`Menu "${id}" not found`);
    }

    const customer = menu.customer_id ? await this.prisma.customer.findUnique({
      where: { id: menu.customer_id },
      select: {
        name: true,
      },
    }) : null;

    const categoryIds = [
      ...new Set(
        menu.menu_items.map((item) => item.category_id),
      ),
    ];

    const subcategoryIds = [
      ...new Set(
        menu.menu_items.map((item) => item.subcategory_id),
      ),
    ];

    const [
      categories,
      subcategories,
      terms,
      linkedOrder,
    ] = await Promise.all([
      categoryIds.length
        ? this.prisma.category.findMany({
            where: {
              id: { in: categoryIds },
            },
          })
        : [],

      subcategoryIds.length
        ? this.prisma.subCategory.findMany({
            where: {
              id: { in: subcategoryIds },
            },
          })
        : [],

      this.prisma.termsAndConditions.findMany({
        where: {
          type: 'MENU_ITEM',
          is_active: true,
        },
        orderBy: [
          { sort_order: 'asc' },
          { createdAt: 'asc' },
        ],
      }),

      menu.order_id
        ? this.prisma.order.findUnique({
            where: {
              id: menu.order_id,
            },
            select: {
              invoiceNumber: true,
              order_type: true,
            },
          })
        : null,
    ]);

    const categoryNames = new Map(
      categories.map((category) => [
        category.id,
        category.name,
      ]),
    );

    const subcategoryNames = new Map(
      subcategories.map((subcategory) => [
        subcategory.id,
        subcategory.name,
      ]),
    );

    const grouped = new Map<
      string,
      typeof menu.menu_items
    >();

    for (const item of menu.menu_items) {
      grouped.set(item.category_id, [
        ...(grouped.get(item.category_id) || []),
        item,
      ]);
    }

    const menuDateTime = this.eventDateTime(menu.date);
    const menuCategories = [...grouped.entries()].map(([categoryId, items]) => ({
      name: categoryNames.get(categoryId) || 'Category',
      items: items.map((item) => ({
        name: subcategoryNames.get(item.subcategory_id) || 'Menu item',
        description: item.description,
      })),
    }));
    const gridEntries = menuCategories.flatMap((category) => [
      { name: category.name, description: '', heading: true },
      ...category.items.map((item) => ({ ...item, heading: false })),
    ]);
    let midpoint = Math.ceil(gridEntries.length / 2);
    if (gridEntries[midpoint - 1]?.heading && midpoint > 1) midpoint--;
    const leftEntries = gridEntries.slice(0, midpoint);
    const rightEntries = gridEntries.slice(midpoint);
    if (rightEntries.length && !rightEntries[0].heading) {
      const category = leftEntries.slice().reverse().find((entry) => entry.heading);
      if (category) rightEntries.unshift(category);
    }
    const menuRows = Array.from({ length: Math.max(leftEntries.length, rightEntries.length) }, (_, index) => ({
      left: leftEntries[index] || null,
      right: rightEntries[index] || null,
    }));

    const html = await this.renderTemplate(
      'menu.template.html',
      {
        title: `Menu ${menu.menu_code}`,
        menuCode: menu.menu_code,
        menuName: menu.name,

        customerName:
          customer?.name || menu.name,

        menuDate: menuDateTime.date,
        menuTime: menuDateTime.time,

        mobile: menu.mobile,
        mobile2: menu.mobile2,
        address: menu.address,
        description: menu.description || '',

        linkedOrder: linkedOrder
          ? `${
              linkedOrder.order_type === 'quotation'
                ? 'Quotation'
                : 'Order'
            } ${linkedOrder.invoiceNumber}`
          : '',

        menuRows,

        terms: terms.map(
          (term) => term.description,
        ),
      },
    );

    return {
      buffer: await this.renderPdf(html),

      filename: `${this.safeFilename(
        'menu',
        menu.menu_code,
      )}.pdf`,
    };
  }

  /**
   * Render Handlebars HTML template.
   */
  private async renderTemplate(
    templateName: string,
    data: Record<string, unknown>,
  ): Promise<string> {
    const templatePath = this.findAssetPath(templateName);

    const stylesheetPath = this.findAssetPath(templateName === 'menu.template.html' ? 'menu.styles.css' : 'invoice.styles.css');

    if (!templatePath || !stylesheetPath) {
      throw new ServiceUnavailableException(
        'PDF templates or their stylesheet are missing from the backend build.',
      );
    }

    const [
      templateSource,
      styles,
      gujaratiRegularFont,
      gujaratiBoldFont,
    ] = await Promise.all([
      readFile(templatePath, 'utf8'),
      readFile(stylesheetPath, 'utf8'),
      readFile(
        require.resolve(
          '@fontsource/noto-sans-gujarati/files/noto-sans-gujarati-gujarati-400-normal.woff2',
        ),
        'base64',
      ),
      readFile(
        require.resolve(
          '@fontsource/noto-sans-gujarati/files/noto-sans-gujarati-gujarati-700-normal.woff2',
        ),
        'base64',
      ),
    ]);

    const template = Handlebars.compile(templateSource);

    return template({
      ...data,
      styles: `
        @font-face {
          font-family: "Noto Sans Gujarati";
          src: url(data:font/woff2;base64,${gujaratiRegularFont}) format("woff2");
          font-style: normal;
          font-weight: 400;
        }
        @font-face {
          font-family: "Noto Sans Gujarati";
          src: url(data:font/woff2;base64,${gujaratiBoldFont}) format("woff2");
          font-style: normal;
          font-weight: 700;
        }
        ${styles}
      `,
    });
  }

  /**
   * Locate compiled or source PDF assets.
   */
  private findAssetPath(filename: string): string | undefined {
    const candidates = [
      join(__dirname, 'templates', filename),

      join(
        process.cwd(),
        'src',
        'pdf',
        'templates',
        filename,
      ),
    ];

    return candidates.find((candidate) =>
      existsSync(candidate),
    );
  }

  /**
   * Generate PDFs with a local browser on Windows and serverless Chromium elsewhere.
   */
  private async renderPdf(html: string): Promise<Buffer> {
    let browser:
      | Awaited<
          ReturnType<PuppeteerClient['launch']>
        >
      | undefined;

    try {
      this.logger.log('Starting PDF generation...');

      const { puppeteer, chromium } =
        await loadPdfRuntime(
          pathToFileURL(
            require.resolve('puppeteer-core'),
          ).href,
          pathToFileURL(
            require.resolve('@sparticuz/chromium'),
          ).href,
        );

      if (process.platform === 'win32') {
        const executablePath = this.findLocalBrowser();
        browser = await puppeteer.launch({
          args: ['--no-sandbox'],
          executablePath,
          headless: true,
        });
      } else {
        const executablePath =
          await chromium.executablePath();

        browser = await puppeteer.launch({
          args: await puppeteer.defaultArgs({
            args: chromium.args,
            headless: 'shell',
          }),
          executablePath,
          headless: 'shell',
        });
      }

      const page = await browser.newPage();

      await page.setContent(html, {
        waitUntil: 'load',
        timeout: 30_000,
      });

      // Wait for fonts to become ready before generating PDF.
      await page.evaluate(async () => {
        await document.fonts.ready;
      });

      const pdf = await page.pdf({
        format: 'A4',
        printBackground: true,
        preferCSSPageSize: true,

        margin: {
          top: '12mm',
          bottom: '15mm',
          left: '13mm',
          right: '13mm',
        },
      });

      this.logger.log('PDF generated successfully.');

      return Buffer.from(pdf);
    } catch (error: unknown) {
      const message =
        error instanceof Error
          ? error.message
          : String(error);

      this.logger.error(
        `PDF generation failed: ${message}`,
        error instanceof Error ? error.stack : undefined,
      );

      throw new ServiceUnavailableException(
        `PDF generation failed: ${message}`,
      );
    } finally {
      if (browser) {
        await browser.close().catch((error: unknown) => {
          this.logger.warn(
            `Browser cleanup failed: ${
              error instanceof Error
                ? error.message
                : String(error)
            }`,
          );
        });
      }
    }
  }

  /**
   * Find a locally installed browser for Windows development.
   * @sparticuz/chromium only provides the Linux binary used on Vercel.
   */
  private findLocalBrowser(): string {
    const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
    const programFilesX86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const localAppData = process.env.LOCALAPPDATA || '';
    const candidates = [
      process.env.CHROME_BIN,
      process.env.CHROME_PATH,
      join(programFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      join(programFilesX86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      join(programFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      join(programFilesX86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      localAppData && join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      localAppData && join(localAppData, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    ];
    const executablePath = candidates.find(
      (candidate): candidate is string => Boolean(candidate && existsSync(candidate)),
    );

    if (!executablePath) {
      throw new ServiceUnavailableException(
        'Chrome or Edge was not found. Install a browser or set CHROME_BIN to its executable path.',
      );
    }

    return executablePath;
  }

  /**
   * Validate MongoDB document ID.
   */
  private validateId(id: string): void {
    if (!/^[a-fA-F0-9]{24}$/.test(id)) {
      throw new NotFoundException(
        'Invalid document ID',
      );
    }
  }

  /**
   * Format date.
   */
  private date(
    value: Date | string | null | undefined,
  ): string {
    return value
      ? new Date(value).toLocaleDateString('en-IN', {
          year: 'numeric',
          month: 'short',
          day: 'numeric',
        })
      : '—';
  }

  /**
   * Format event date and time.
   */
  private eventDateTime(value: Date | string) {
    const date = new Date(value);

    const isLegacyDateOnly =
      date.getUTCHours() === 0 &&
      date.getUTCMinutes() === 0 &&
      date.getUTCSeconds() === 0;

    return {
      date: date.toLocaleDateString('en-IN', {
        year: 'numeric',
        month: 'short',
        day: 'numeric',

        timeZone: isLegacyDateOnly
          ? 'UTC'
          : 'Asia/Kolkata',
      }),

      time: isLegacyDateOnly
        ? '00:00'
        : date.toLocaleTimeString('en-IN', {
            timeZone: 'Asia/Kolkata',
            hour: '2-digit',
            minute: '2-digit',
          }),
    };
  }

  /**
   * Format currency.
   */
  private money(value: unknown): string {
    return `₹${Number(value || 0).toLocaleString(
      'en-IN',
      {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      },
    )}`;
  }

  /**
   * Generate safe PDF filename.
   */
  private safeFilename(
    type: string,
    reference: string,
  ): string {
    return `${type}-${reference}`
      .replace(/[^a-zA-Z0-9._-]/g, '-')
      .replace(/-+/g, '-');
  }
}
