import { Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import Handlebars from 'handlebars';
import { constants as fsConstants, existsSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import { PrismaService } from '../prisma/prisma.service';

const execFileAsync = promisify(execFile);

@Injectable()
export class PdfService {
  private puppeteerPromise?: Promise<any>;
  private chromiumPromise?: Promise<any>;

  constructor(private readonly prisma: PrismaService) {}

  async generateOrderPdf(id: string) {
    this.validateId(id);
    const order = await this.prisma.order.findUnique({
      where: { id },
      include: {
        customer: true,
        items: true,
        payments: { orderBy: { createdAt: 'asc' } },
        history: { orderBy: { createdAt: 'asc' } },
      },
    });
    if (!order) throw new NotFoundException(`Order "${id}" not found`);

    const isQuotation = order.order_type === 'quotation';
    const title = isQuotation ? 'Quotation' : 'Order';
    const totalPaid = Number(order.paidAmount || 0) + Number(order.advanceAmount || 0);
    const html = await this.renderTemplate('invoice.template.html', {
      title,
      invoiceNumber: order.invoiceNumber,
      status: order.status,
      documentDate: this.date(order.order_date || order.createdAt),
      customerName: order.customer?.name || order.customerName || '—',
      customerPhone: order.mobile || order.customer?.mobile_number || '',
      customerPhone2: order.mobile2 || order.customer?.mobile_number_2 || '',
      customerAddress: order.address || order.customer?.address || '',
      items: order.items.map((item) => ({
        description: item.description,
        qty: item.qty,
        rate: this.money(item.rate),
        amount: this.money(item.amount),
      })),
      subTotal: this.money(order.subTotal),
      cgst: this.money(order.cgstAmount),
      sgst: this.money(order.sgstAmount),
      total: this.money(order.totalAmount),
      advance: this.money(order.advanceAmount),
      paid: this.money(order.paidAmount),
      balance: this.money(Number(order.totalAmount) - totalPaid),
      payments: order.payments.map((payment) => ({
        mode: payment.mode,
        note: payment.note,
        date: this.date(payment.createdAt),
        amount: this.money(payment.amount),
      })),
      history: order.history.map((entry) => ({
        action: entry.action.replace(/_/g, ' '),
        description: entry.description,
        date: this.date(entry.createdAt),
      })),
    });

    return {
      buffer: await this.renderPdf(html),
      filename: `${this.safeFilename(isQuotation ? 'quotation' : 'order', order.invoiceNumber)}.pdf`,
    };
  }

  async generateMenuPdf(id: string) {
    this.validateId(id);
    const menu = await this.prisma.menu.findUnique({ where: { id }, include: { menu_items: true } });
    if (!menu) throw new NotFoundException(`Menu "${id}" not found`);
    const customer = await this.prisma.customer.findUnique({ where: { id: menu.customer_id }, select: { name: true } });

    const categoryIds = [...new Set(menu.menu_items.map((item) => item.category_id))];
    const subcategoryIds = [...new Set(menu.menu_items.map((item) => item.subcategory_id))];
    const [categories, subcategories, terms, linkedOrder] = await Promise.all([
      categoryIds.length ? this.prisma.category.findMany({ where: { id: { in: categoryIds } } }) : [],
      subcategoryIds.length ? this.prisma.subCategory.findMany({ where: { id: { in: subcategoryIds } } }) : [],
      this.prisma.termsAndConditions.findMany({ where: { type: 'MENU_ITEM', is_active: true }, orderBy: [{ sort_order: 'asc' }, { createdAt: 'asc' }] }),
      menu.order_id ? this.prisma.order.findUnique({ where: { id: menu.order_id }, select: { invoiceNumber: true, order_type: true } }) : null,
    ]);
    const categoryNames = new Map(categories.map((category) => [category.id, category.name]));
    const subcategoryNames = new Map(subcategories.map((subcategory) => [subcategory.id, subcategory.name]));
    const grouped = new Map<string, typeof menu.menu_items>();
    for (const item of menu.menu_items) {
      grouped.set(item.category_id, [...(grouped.get(item.category_id) || []), item]);
    }
    const menuDateTime = this.eventDateTime(menu.date);
    const html = await this.renderTemplate('menu.template.html', {
      title: `Menu ${menu.menu_code}`,
      menuCode: menu.menu_code,
      menuName: menu.name,
      customerName: customer?.name || menu.name,
      menuDate: menuDateTime.date,
      menuTime: menuDateTime.time,
      mobile: menu.mobile,
      mobile2: menu.mobile2,
      address: menu.address,
      linkedOrder: linkedOrder
        ? `${linkedOrder.order_type === 'quotation' ? 'Quotation' : 'Order'} ${linkedOrder.invoiceNumber}`
        : '',
      categories: [...grouped.entries()].map(([categoryId, items]) => ({
        name: categoryNames.get(categoryId) || 'Category',
        count: items.length,
        itemLabel: items.length === 1 ? 'item' : 'items',
        items: items.map((item) => ({
          name: subcategoryNames.get(item.subcategory_id) || 'Menu item',
          description: item.description,
        })),
      })),
      terms: terms.map((term) => term.description),
    });

    return {
      buffer: await this.renderPdf(html),
      filename: `${this.safeFilename('menu', menu.menu_code)}.pdf`,
    };
  }

  private async renderTemplate(templateName: string, data: Record<string, unknown>) {
    const templatePath = this.findAssetPath(templateName);
    const stylesheetPath = this.findAssetPath('invoice.styles.css');
    if (!templatePath || !stylesheetPath) {
      throw new ServiceUnavailableException('PDF templates or their stylesheet are missing from the backend build.');
    }

    const [templateSource, styles] = await Promise.all([
      readFile(templatePath, 'utf8'),
      readFile(stylesheetPath, 'utf8'),
    ]);
    const template = Handlebars.compile(templateSource);
    return template({ ...data, styles });
  }

  private findAssetPath(filename: string) {
    const candidates = [
      join(__dirname, 'templates', filename),
      join(process.cwd(), 'src', 'pdf', 'templates', filename),
    ];
    return candidates.find((candidate) => existsSync(candidate));
  }

  private async renderPdf(html: string): Promise<Buffer> {
    let browser: any;
    const userDataDir = await mkdtemp(join(tmpdir(), 'catering-puppeteer-'));
    try {
      const isVercel = Boolean(process.env.VERCEL);
      const puppeteer = await this.loadPuppeteer(isVercel);
      const chromium = isVercel ? await this.loadChromium() : undefined;
      browser = await puppeteer.launch({
        executablePath: chromium ? await chromium.executablePath() : await this.findChrome(puppeteer),
        headless: chromium ? 'shell' : true,
        args: chromium ? chromium.args : ['--no-sandbox'],
        defaultViewport: chromium?.defaultViewport,
        userDataDir,
      });
      const page = await browser.newPage();
      await page.setContent(html, { waitUntil: 'load' });
      const pdf = await page.pdf({
        format: 'A4',
        printBackground: true,
        margin: { top: '12mm', bottom: '15mm', left: '13mm', right: '13mm' },
      });
      return Buffer.from(pdf);
    } catch (error: any) {
      if (process.env.VERCEL) {
        throw new ServiceUnavailableException(`Could not generate the PDF on Vercel: ${error?.message || 'Chromium failed to launch'}`);
      }
      try {
        return await this.renderPdfWithChrome(html);
      } catch (fallbackError: any) {
        throw new ServiceUnavailableException(
          `Could not generate the PDF with Puppeteer or Chromium: ${fallbackError?.message || error?.message || 'browser process failed'}`,
        );
      }
    } finally {
      await browser?.close();
      await rm(userDataDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  private async renderPdfWithChrome(html: string) {
    const chrome = await this.findChrome(await this.loadPuppeteer(false));
    const tempDirectory = await mkdtemp(join(tmpdir(), 'catering-pdf-'));
    const htmlPath = join(tempDirectory, 'document.html');
    const pdfPath = join(tempDirectory, 'document.pdf');
    try {
      await writeFile(htmlPath, html, 'utf8');
      await execFileAsync(chrome, [
        '--headless=new', '--disable-gpu', '--no-sandbox', '--no-first-run', '--no-default-browser-check',
        '--disable-background-networking', '--no-pdf-header-footer', `--user-data-dir=${join(tempDirectory, 'chrome-profile')}`,
        `--print-to-pdf=${pdfPath}`, pathToFileURL(htmlPath).href,
      ], { timeout: 45_000, windowsHide: true, maxBuffer: 2 * 1024 * 1024 });
      return await readFile(pdfPath);
    } finally {
      await rm(tempDirectory, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  private async findChrome(puppeteer: any) {
    const candidates = [
      await puppeteer.executablePath().catch(() => ''),
      process.env.CHROME_BIN || process.env.CHROME_PATH || '',
      ...(process.platform === 'win32'
        ? [
            'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
            'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
            'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
            'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
          ]
        : ['google-chrome', 'chromium', 'chromium-browser', 'microsoft-edge']),
    ].filter(Boolean);

    for (const candidate of candidates) {
      if (candidate.includes('/') || candidate.includes('\\')) {
        try {
          await access(candidate, fsConstants.X_OK);
          return candidate;
        } catch {
          continue;
        }
      }
      for (const directory of (process.env.PATH || '').split(delimiter)) {
        const candidatePath = join(directory, candidate);
        if (existsSync(candidatePath)) return candidatePath;
      }
    }

    throw new Error('Chrome or Chromium is unavailable. Install a Puppeteer browser or set CHROME_BIN to its executable path.');
  }

  private loadPuppeteer(isVercel = Boolean(process.env.VERCEL)) {
    const packageName = isVercel ? 'puppeteer-core' : 'puppeteer';
    this.puppeteerPromise ??= (new Function('specifier', 'return import(specifier)') as (specifier: string) => Promise<any>)(packageName)
      .then((module) => module.default ?? module);
    return this.puppeteerPromise;
  }

  private loadChromium() {
    this.chromiumPromise ??= (new Function('specifier', 'return import(specifier)') as (specifier: string) => Promise<any>)('@sparticuz/chromium')
      .then((module) => module.default ?? module);
    return this.chromiumPromise;
  }

  private validateId(id: string) {
    if (!/^[a-fA-F0-9]{24}$/.test(id)) throw new NotFoundException('Invalid document ID');
  }

  private date(value: Date | string | null | undefined) {
    return value ? new Date(value).toLocaleDateString('en-IN', { year: 'numeric', month: 'short', day: 'numeric' }) : '—';
  }

  private eventDateTime(value: Date | string) {
    const date = new Date(value);
    const isLegacyDateOnly = date.getUTCHours() === 0 && date.getUTCMinutes() === 0 && date.getUTCSeconds() === 0;
    return {
      date: date.toLocaleDateString('en-IN', {
        year: 'numeric', month: 'short', day: 'numeric',
        timeZone: isLegacyDateOnly ? 'UTC' : 'Asia/Kolkata',
      }),
      time: isLegacyDateOnly
        ? '00:00'
        : date.toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' }),
    };
  }

  private money(value: unknown) {
    return `₹${Number(value || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }

  private safeFilename(type: string, reference: string) {
    return `${type}-${reference}`.replace(/[^a-zA-Z0-9._-]/g, '-').replace(/-+/g, '-');
  }
}
