import {
    BadRequestException,
    Injectable,
    NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { CreateOrderDto } from './dto/create-order.dto';
import { UpdateOrderDto } from './dto/update-order.dto';
import { AddPaymentDto } from './dto/add-payment.dto';
import { OrderStatus, OrderType } from '@prisma/client';

@Injectable()
export class OrderService {
    constructor(private readonly prisma: PrismaService) { }

    /**
     * Generate a unique invoice number: INV-YYYYMMDD-XXXX
     */
    private async generateInvoiceNumber(orderType: 'order' | 'quotation' = 'order'): Promise<string> {
        const now = new Date();
        const dateStr =
            now.getFullYear().toString() +
            (now.getMonth() + 1).toString().padStart(2, '0') +
            now.getDate().toString().padStart(2, '0');

        const prefix = `${orderType === 'quotation' ? 'QUO' : 'INV'}-${dateStr}-`;

        // Find the last invoice of today to increment
        const lastOrder = await this.prisma.order.findFirst({
            where: { invoiceNumber: { startsWith: prefix } },
            orderBy: { invoiceNumber: 'desc' },
            select: { invoiceNumber: true },
        });

        let seq = 1;
        if (lastOrder) {
            const lastSeq = parseInt(lastOrder.invoiceNumber.split('-').pop() || '0', 10);
            seq = lastSeq + 1;
        }

        return `${prefix}${seq.toString().padStart(4, '0')}`;
    }

    private calculateAmounts(items: { qty: number; rate: number }[]) {
        const subTotal = items.reduce(
            (sum, item) => sum + parseFloat((item.qty * item.rate).toFixed(2)),
            0,
        );
        const totalAmount = parseFloat(subTotal.toFixed(2));

        return { subTotal: totalAmount, totalAmount };
    }

    /**
     * Determine order status from paidAmount vs totalAmount.
     */
    private resolveStatus(paidAmount: number, totalAmount: number): OrderStatus {
        if (paidAmount >= totalAmount) return OrderStatus.PAID;
        if (paidAmount > 0) return OrderStatus.PARTIAL_PAID;
        return OrderStatus.NEW;
    }

    /**
     * Create a new order with line items.
     */
    async create(dto: CreateOrderDto) {
        const orderType = dto.order_type ?? 'order';
        const invoiceNumber = await this.generateInvoiceNumber(orderType);

        // Validate customer exists
        const customer = await this.prisma.customer.findUnique({
            where: { id: dto.customerId },
        });
        if (!customer) {
            throw new NotFoundException(`Customer with ID "${dto.customerId}" not found`);
        }

        const { subTotal, totalAmount } = this.calculateAmounts(dto.items);

        const advanceAmount = dto.advanceAmount ?? 0;
        if (advanceAmount > totalAmount) {
            throw new BadRequestException('Advance amount cannot exceed the order total');
        }

        const order = await this.prisma.order.create({
            data: {
                invoiceNumber,
                order_type: orderType === 'quotation' ? OrderType.quotation : OrderType.order,
                order_date: dto.order_date ? new Date(dto.order_date) : undefined,
                advanceAmount,
                customerId: dto.customerId,
                customerName: dto.customerName ?? customer.name,
                mobile: dto.mobile ?? customer.mobile_number,
                mobile2: dto.mobile2 ?? customer.mobile_number_2,
                address: dto.address ?? customer.address,
                notes: dto.notes,
                subTotal,
                totalAmount,
                paidAmount: 0,
                status: this.resolveStatus(advanceAmount, totalAmount),
                items: {
                    create: dto.items.map((item) => ({
                        description: item.description,
                        qty: item.qty,
                        rate: item.rate,
                        amount: parseFloat((item.qty * item.rate).toFixed(2)),
                    })),
                },
                history: {
                    create: {
                        action: 'CREATED',
                        description: `${orderType === 'quotation' ? 'Quotation' : 'Order'} ${invoiceNumber} created. Total: ₹${totalAmount}. Advance: ₹${advanceAmount}`,
                    },
                },
            },
            include: { customer: true, items: true, payments: true, history: true },
        });

        return order;
    }

    /**
     * Return all orders (newest first) with items + payments.
     */
    async findAll(query: { page?: string; limit?: string; search?: string; type?: string; quotationStatus?: string } = {}) {
        const include = { items: true, payments: true, customer: true };
        if (!query.page && !query.limit && !query.search && !query.type) {
            return this.prisma.order.findMany({ orderBy: { createdAt: 'desc' }, include });
        }

        const allowedLimits = [5, 10, 20, 50, 100];
        const requestedLimit = Number(query.limit ?? 10);
        const limit = allowedLimits.includes(requestedLimit) ? requestedLimit : 10;
        const requestedPage = Number(query.page ?? 1);
        const safePage = Number.isInteger(requestedPage) && requestedPage > 0 ? requestedPage : 1;
        const search = query.search?.trim();
        const where: any = {};
        const rejected = { history: { some: { action: 'QUOTATION_REJECTED' } } };
        const notRejected = { history: { none: { action: 'QUOTATION_REJECTED' } } };
        const today = this.quotationDayStart();
        if (query.type === 'quotation') {
            const status = query.quotationStatus ?? 'all';
            if (!['all', 'pending', 'expired', 'rejected'].includes(status)) throw new BadRequestException('Invalid quotation status filter');
            if (status === 'rejected') where.AND = [rejected];
            else if (status === 'expired') where.AND = [{ order_type: 'quotation' }, notRejected, { order_date: { lt: today } }];
            else if (status === 'pending') where.AND = [{ order_type: 'quotation' }, notRejected, { OR: [{ order_date: null }, { order_date: { isSet: false } }, { order_date: { gte: today } }] }];
            else where.AND = [{ OR: [{ order_type: 'quotation' }, rejected] }];
        }
        if (query.type === 'order') where.AND = [{ OR: [{ order_type: 'order' }, { order_type: null }] }, notRejected];
        if (search) {
            where.OR = [
                { invoiceNumber: { contains: search, mode: 'insensitive' } },
                { customerName: { contains: search, mode: 'insensitive' } },
                { customer: { is: { name: { contains: search, mode: 'insensitive' } } } },
                { customer: { is: { customer_id: { contains: search, mode: 'insensitive' } } } },
                { mobile: { contains: search, mode: 'insensitive' } },
                { mobile2: { contains: search, mode: 'insensitive' } },
            ];
            const statusSearch = search.toUpperCase().replace(/[\\s-]+/g, '_');
            if (Object.values(OrderStatus).includes(statusSearch as OrderStatus)) {
                where.OR.push({ status: statusSearch as OrderStatus });
            }
        }

        const total = await this.prisma.order.count({ where });
        const totalPages = Math.ceil(total / limit);
        const page = totalPages ? Math.min(safePage, totalPages) : 1;
        const data = await this.prisma.order.findMany({
            where,
            orderBy: { createdAt: 'desc' },
            skip: (page - 1) * limit,
            take: limit,
            include: query.type === 'quotation' ? { ...include, history: { where: { action: 'QUOTATION_REJECTED' }, select: { action: true } } } : include,
        });
        const rows = query.type === 'quotation' ? data.map((row: any) => {
            const { history, ...rest } = row;
            return this.withQuotationStatus(rest, history);
        }) : data;
        return { data: rows, total, page, limit, totalPages };
    }

    /**
     * Return a single order with all relations.
     */
    async findOne(id: string) {
        this.validateObjectId(id);

        const order = await this.prisma.order.findUnique({
            where: { id },
            include: {
                customer: true,
                items: true,
                payments: { orderBy: { createdAt: 'desc' } },
                history: { orderBy: { createdAt: 'desc' } },
            },
        });

        if (!order) {
            throw new NotFoundException(`Order with ID "${id}" not found`);
        }

        return this.withQuotationStatus(order, order.history);
    }

    private quotationDayStart() {
        const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
            timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
        }).formatToParts(new Date()).map(({ type, value }) => [type, value]));
        return new Date(`${parts.year}-${parts.month}-${parts.day}T00:00:00.000Z`);
    }

    private withQuotationStatus(order: any, history: Array<{ action: string }>) {
        const rejected = history.some((entry) => entry.action === 'QUOTATION_REJECTED');
        if (!rejected && order.order_type !== OrderType.quotation) return order;
        const expired = order.order_date && new Date(order.order_date) < this.quotationDayStart();
        return { ...order, order_type: OrderType.quotation, quotation_status: rejected ? 'rejected' : expired ? 'expired' : 'pending' };
    }

    /** Update an order and recalculate totals and status. */
    async update(id: string, dto: UpdateOrderDto) {
        this.validateObjectId(id);

        const existing = await this.prisma.order.findUnique({
            where: { id },
            include: { items: true },
        });

        if (!existing) {
            throw new NotFoundException(`Order with ID "${id}" not found`);
        }

        // Validate customer exists if customerId is being changed
        if (dto.customerId) {
            const customer = await this.prisma.customer.findUnique({
                where: { id: dto.customerId },
            });
            if (!customer) {
                throw new NotFoundException(`Customer with ID "${dto.customerId}" not found`);
            }
        }

        // If items are provided, replace them
        let items = existing.items;
        if (dto.items && dto.items.length > 0) {
            // Delete old items
            await this.prisma.orderItem.deleteMany({ where: { order_id: id } });
            items = dto.items.map((item) => ({
                ...item,
                amount: parseFloat((item.qty * item.rate).toFixed(2)),
            })) as any;
        }

        const { subTotal, totalAmount } = this.calculateAmounts(
            dto.items && dto.items.length > 0
                ? dto.items.map((i) => ({ qty: i.qty, rate: i.rate }))
                : existing.items,
        );

        const advanceAmount = dto.advanceAmount ?? existing.advanceAmount ?? 0;
        if (advanceAmount + existing.paidAmount > totalAmount) {
            throw new BadRequestException('Advance and recorded payments cannot exceed the order total');
        }
        const status = this.resolveStatus(existing.paidAmount + advanceAmount, totalAmount);

        const changes: string[] = [];
        if (dto.customerId && dto.customerId !== existing.customerId)
            changes.push(`Customer: ${existing.customerId} → ${dto.customerId}`);
        if (dto.items) changes.push(`Items updated (${dto.items.length} items)`);
        if (dto.order_date !== undefined && dto.order_date !== existing.order_date?.toISOString().slice(0, 10))
            changes.push(`Date updated to ${dto.order_date}`);
        if (dto.advanceAmount !== undefined && dto.advanceAmount !== existing.advanceAmount)
            changes.push(`Advance: ₹${existing.advanceAmount} → ₹${dto.advanceAmount}`);
        if (totalAmount !== existing.totalAmount)
            changes.push(`Total: ₹${existing.totalAmount} → ₹${totalAmount}`);

        const updateData: any = {
            customerId: dto.customerId ?? existing.customerId,
            order_date: dto.order_date ? new Date(dto.order_date) : existing.order_date,
            advanceAmount,
            customerName: dto.customerName ?? existing.customerName,
            mobile: dto.mobile ?? existing.mobile,
            mobile2: dto.mobile2 ?? existing.mobile2,
            address: dto.address ?? existing.address,
            notes: dto.notes ?? existing.notes,
            subTotal,
            totalAmount,
            status,
        };

        // Create new items if provided
        if (dto.items && dto.items.length > 0) {
            updateData.items = {
                create: dto.items.map((item) => ({
                    description: item.description,
                    qty: item.qty,
                    rate: item.rate,
                    amount: parseFloat((item.qty * item.rate).toFixed(2)),
                })),
            };
        }

        // Log history
        if (changes.length > 0) {
            updateData.history = {
                create: {
                    action: 'UPDATED',
                    description: changes.join('. '),
                },
            };
        }

        const updated = await this.prisma.order.update({
            where: { id },
            data: updateData,
            include: { customer: true, items: true, payments: true, history: true },
        });

        return updated;
    }

    /** Convert an unconfirmed quotation into an order. */
    async confirmQuotation(id: string) {
        this.validateObjectId(id);

        const existing = await this.prisma.order.findUnique({ where: { id } });
        if (!existing) {
            throw new NotFoundException(`Order with ID "${id}" not found`);
        }
        if (existing.order_type !== OrderType.quotation) {
            throw new BadRequestException('Only an unconfirmed quotation can be confirmed');
        }
        const rejected = await this.prisma.orderHistory.findFirst({ where: { order_id: id, action: 'QUOTATION_REJECTED' } });
        if (rejected) throw new BadRequestException('A rejected quotation cannot be confirmed');
        if (existing.order_date && existing.order_date < this.quotationDayStart()) throw new BadRequestException('Update the event date before confirming an expired quotation');

        const updated = await this.prisma.order.update({
            where: { id },
            data: {
                order_type: OrderType.order,
                history: {
                    create: {
                        action: 'QUOTATION_CONFIRMED',
                        description: `Quotation ${existing.invoiceNumber} confirmed as an order.`,
                    },
                },
            },
            include: { customer: true, items: true, payments: true, history: true },
        });
        await this.prisma.menu.updateMany({ where: { order_id: id }, data: { status: 'IN_PROGRESS' } });
        return updated;
    }

    async rejectQuotation(id: string) {
        this.validateObjectId(id);
        const order = await this.prisma.order.findUnique({ where: { id } });
        if (!order || order.order_type !== OrderType.quotation) throw new BadRequestException('Only a quotation can be rejected');
        const alreadyRejected = await this.prisma.orderHistory.findFirst({ where: { order_id: id, action: 'QUOTATION_REJECTED' } });
        if (alreadyRejected) throw new BadRequestException('This quotation has already been rejected');
        await this.prisma.orderHistory.create({ data: { order_id: id, action: 'QUOTATION_REJECTED', description: `Quotation ${order.invoiceNumber} rejected.` } });
        await this.prisma.menu.updateMany({ where: { order_id: id }, data: { status: 'REJECTED' } });
        return this.findOne(id);
    }

    /**
     * Delete an order and all related data (cascade).
     */
    async remove(id: string) {
        this.validateObjectId(id);

        const existing = await this.prisma.order.findUnique({ where: { id } });
        if (!existing) {
            throw new NotFoundException(`Order with ID "${id}" not found`);
        }

        // Delete related records first (MongoDB doesn't auto-cascade)
        await this.prisma.orderItem.deleteMany({ where: { order_id: id } });
        await this.prisma.payment.deleteMany({ where: { order_id: id } });
        await this.prisma.orderHistory.deleteMany({ where: { order_id: id } });
        await this.prisma.order.delete({ where: { id } });

        const label = existing.order_type === OrderType.quotation ? 'Quotation' : 'Order';
        return { message: `${label} ${existing.invoiceNumber} deleted successfully` };
    }

    /**
     * Add a payment to an order.
     * Auto-updates paidAmount and status.
     */
    async addPayment(orderId: string, dto: AddPaymentDto) {
        this.validateObjectId(orderId);

        const order = await this.prisma.order.findUnique({ where: { id: orderId } });
        if (!order) {
            throw new NotFoundException(`Order with ID "${orderId}" not found`);
        }
        if (order.order_type === OrderType.quotation) {
            throw new BadRequestException('Confirm this quotation before recording a payment');
        }

        const remaining = parseFloat((order.totalAmount - order.paidAmount - (order.advanceAmount ?? 0)).toFixed(2));
        if (dto.amount > remaining) {
            throw new BadRequestException(
                `Payment amount ₹${dto.amount} exceeds remaining balance ₹${remaining}`,
            );
        }

        const newPaidAmount = parseFloat((order.paidAmount + dto.amount).toFixed(2));
        const newStatus = this.resolveStatus(newPaidAmount + (order.advanceAmount ?? 0), order.totalAmount);

        // Create payment + update order + log history in one operation
        const payment = await this.prisma.payment.create({
            data: {
                order_id: orderId,
                amount: dto.amount,
                mode: dto.mode,
                chequeNumber: dto.chequeNumber,
                chequeDate: dto.chequeDate,
                chequeBank: dto.chequeBank,
                note: dto.note,
            },
        });

        const statusChanged = newStatus !== order.status;
        const historyEntries: { action: string; description: string }[] = [
            {
                action: 'PAYMENT_ADDED',
                description: `Payment of ₹${dto.amount} received via ${dto.mode}${dto.chequeNumber ? ` (Cheque: ${dto.chequeNumber})` : ''}. Paid: ₹${newPaidAmount + (order.advanceAmount ?? 0)} / ₹${order.totalAmount}`,
            },
        ];

        if (statusChanged) {
            historyEntries.push({
                action: 'STATUS_CHANGED',
                description: `Status changed from ${order.status} to ${newStatus}`,
            });
        }

        await this.prisma.order.update({
            where: { id: orderId },
            data: {
                paidAmount: newPaidAmount,
                status: newStatus,
                history: { create: historyEntries },
            },
        });
        if (newStatus === OrderStatus.PAID) await this.prisma.menu.updateMany({ where: { order_id: orderId }, data: { status: 'COMPLETED' } });

        // Return the updated order
        return this.findOne(orderId);
    }

    /**
     * Get order history.
     */
    async getHistory(orderId: string) {
        this.validateObjectId(orderId);

        const order = await this.prisma.order.findUnique({ where: { id: orderId } });
        if (!order) {
            throw new NotFoundException(`Order with ID "${orderId}" not found`);
        }

        return this.prisma.orderHistory.findMany({
            where: { order_id: orderId },
            orderBy: { createdAt: 'desc' },
        });
    }

    /**
     * Validates that a string is a valid MongoDB ObjectId (24-char hex).
     */
    private validateObjectId(id: string): void {
        const objectIdRegex = /^[a-fA-F0-9]{24}$/;
        if (!objectIdRegex.test(id)) {
            throw new BadRequestException(`"${id}" is not a valid MongoDB ObjectId`);
        }
    }
}
