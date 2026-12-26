import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { CreateMenuDto } from './dto/create-menu.dto';
import { UpdateMenuDto } from './dto/update-menu.dto';
import { MenuItemDto } from './dto/menu-item.dto';
import { MenuStatus, OrderType } from '@prisma/client';

@Injectable()
export class MenusService {
    constructor(private readonly prisma: PrismaService) {}

    async create(dto: CreateMenuDto) {
        const menuItems = dto.menu_items ?? [];
        await this.validateReferences(dto.customer_id ?? undefined, dto.order_id ?? undefined, menuItems);
        const linked = dto.order_id ? await this.prisma.order.findUnique({ where: { id: dto.order_id }, select: { order_type: true } }) : null;
        const menu_code = await this.nextMenuCode();
        return this.prisma.menu.create({
            data: {
                menu_code,
                customer_id: dto.customer_id ?? null,
                name: dto.name,
                mobile: dto.mobile,
                mobile2: dto.mobile2,
                address: dto.address,
                description: dto.description ?? '',
                date: new Date(dto.date),
                status: linked && linked.order_type !== OrderType.quotation ? MenuStatus.IN_PROGRESS : MenuStatus.NEW,
                order_id: dto.order_id,
                menu_items: { create: menuItems.map((item) => this.toItem(item)) },
            },
            include: { menu_items: true },
        });
    }

    async setStatus(id: string, status: MenuStatus) {
        this.validateObjectId(id);
        const menu = await this.prisma.menu.findUnique({ where: { id } });
        if (!menu) throw new NotFoundException(`Menu "${id}" not found`);
        if (status === MenuStatus.EXPIRED && new Date(menu.date).getTime() >= Date.now()) {
            throw new BadRequestException('A menu can expire only after its event date');
        }
        return this.prisma.menu.update({ where: { id }, data: { status }, include: { menu_items: true } });
    }

    async findAll(query: {
        page?: string; limit?: string; search?: string; order_id?: string; status?: string;
        date_from?: string; date_to?: string; linked?: string; sort_by?: string; sort_order?: string;
    } = {}) {
        const include = { menu_items: true };
        if (!query.page && !query.limit && !query.search && !query.order_id && !query.status && !query.date_from && !query.date_to && !query.linked) {
            const menus = await this.prisma.menu.findMany({ orderBy: { createdAt: 'desc' }, include });
            return this.addMenuItemLabels(menus);
        }

        const allowedLimits = [5, 10, 20, 50, 100];
        const requestedLimit = Number(query.limit ?? 10);
        const limit = allowedLimits.includes(requestedLimit) ? requestedLimit : 10;
        const requestedPage = Number(query.page ?? 1);
        const safePage = Number.isInteger(requestedPage) && requestedPage > 0 ? requestedPage : 1;
        const search = query.search?.trim();
        const date: any = {};
        if (query.date_from) date.gte = new Date(query.date_from);
        if (query.date_to) date.lte = new Date(query.date_to);
        const now = new Date();
        if (query.status === 'active' && (!date.gte || date.gte < now)) date.gte = now;
        if (query.status === 'inactive' && (!date.lt || date.lt > now)) date.lt = now;
        const where: any = {
            ...(query.order_id ? { order_id: query.order_id } : {}),
            ...(query.linked === 'linked' ? { order_id: { not: null } } : {}),
            ...(query.linked === 'unlinked' ? { order_id: null } : {}),
            ...(Object.keys(date).length ? { date } : {}),
            ...(search ? {
            OR: [
                { menu_code: { contains: search, mode: 'insensitive' } },
                { name: { contains: search, mode: 'insensitive' } },
                { mobile: { contains: search, mode: 'insensitive' } },
                { address: { contains: search, mode: 'insensitive' } },
                { description: { contains: search, mode: 'insensitive' } },
                { menu_items: { some: { description: { contains: search, mode: 'insensitive' } } } },
            ],
            } : {}),
        };
        if (query.order_id && !query.page && !query.limit) {
            const menus = await this.prisma.menu.findMany({ where, orderBy: { createdAt: 'desc' }, include });
            return this.addMenuItemLabels(menus);
        }
        const total = await this.prisma.menu.count({ where });
        const totalPages = Math.ceil(total / limit);
        const page = totalPages ? Math.min(safePage, totalPages) : 1;
        const sortableFields = ['name', 'date', 'createdAt'];
        const sortBy = sortableFields.includes(query.sort_by || '') ? query.sort_by! : 'createdAt';
        const sortOrder = query.sort_order === 'asc' ? 'asc' : 'desc';
        const data = await this.prisma.menu.findMany({
            where,
            orderBy: { [sortBy]: sortOrder },
            skip: (page - 1) * limit,
            take: limit,
            include,
        });
        return { data: await this.addMenuItemLabels(data), total, page, limit, totalPages };
    }

    private async addMenuItemLabels<T extends { menu_items: Array<{ category_id: string; subcategory_id: string }> }>(menus: T[]) {
        const categoryIds = [...new Set(menus.flatMap((menu) => menu.menu_items.map((item) => item.category_id)))];
        const subcategoryIds = [...new Set(menus.flatMap((menu) => menu.menu_items.map((item) => item.subcategory_id)))];
        const [categories, subcategories] = await Promise.all([
            categoryIds.length ? this.prisma.category.findMany({ where: { id: { in: categoryIds } }, select: { id: true, name: true, name_en: true } }) : [],
            subcategoryIds.length ? this.prisma.subCategory.findMany({ where: { id: { in: subcategoryIds } }, select: { id: true, name: true, name_en: true } }) : [],
        ]);
        const categoryById = new Map(categories.map((category) => [category.id, category]));
        const subcategoryById = new Map(subcategories.map((subcategory) => [subcategory.id, subcategory]));

        const linkedIds = menus.map((menu: any) => menu.order_id).filter(Boolean);
        const linkedOrders = linkedIds.length ? await this.prisma.order.findMany({ where: { id: { in: linkedIds } }, select: { id: true, order_type: true, paidAmount: true, advanceAmount: true, totalAmount: true } }) : [];
        const ordersById = new Map(linkedOrders.map((order) => [order.id, order]));
        return Promise.all(menus.map(async (menu: any) => {
            const order = ordersById.get(menu.order_id);
            let status = menu.status || MenuStatus.NEW;
            if (status === MenuStatus.EXPIRED && new Date(menu.date).getTime() >= Date.now()) status = MenuStatus.NEW;
            if (status !== MenuStatus.REJECTED && status !== MenuStatus.COMPLETED) {
                if (order && order.order_type !== OrderType.quotation && order.paidAmount + (order.advanceAmount || 0) >= order.totalAmount) status = MenuStatus.COMPLETED;
                else if (new Date(menu.date).getTime() < Date.now()) status = MenuStatus.EXPIRED;
                else if (order && order.order_type !== OrderType.quotation) status = MenuStatus.IN_PROGRESS;
            }
            if (status !== menu.status) await this.prisma.menu.update({ where: { id: menu.id }, data: { status } }).catch(() => undefined);
            return {
                ...menu,
                status,
                menu_items: menu.menu_items.map((item: any) => ({
                    ...item,
                    category_name: categoryById.get(item.category_id)?.name_en || categoryById.get(item.category_id)?.name || 'Uncategorized',
                    subcategory_name: subcategoryById.get(item.subcategory_id)?.name_en || subcategoryById.get(item.subcategory_id)?.name || 'Other',
                })),
            };
        }));
    }

    async findOne(id: string) {
        this.validateObjectId(id);
        const menu = await this.prisma.menu.findUnique({ where: { id }, include: { menu_items: true } });
        if (!menu) throw new NotFoundException(`Menu "${id}" not found`);
        const customer = menu.customer_id ? await this.prisma.customer.findUnique({ where: { id: menu.customer_id }, select: { name: true } }) : null;
        const [enriched] = await this.addMenuItemLabels([menu]);
        return { ...enriched, customer };
    }

    async update(id: string, dto: UpdateMenuDto) {
        this.validateObjectId(id);
        const existing = await this.prisma.menu.findUnique({ where: { id } });
        if (!existing) throw new NotFoundException(`Menu "${id}" not found`);

        const customerId = dto.customer_id === null ? undefined : dto.customer_id ?? existing.customer_id ?? undefined;
        if (dto.menu_items) await this.validateReferences(customerId, dto.order_id === null ? undefined : dto.order_id ?? existing.order_id ?? undefined, dto.menu_items);
        else if (dto.customer_id || dto.order_id) await this.validateReferences(customerId, dto.order_id === null ? undefined : dto.order_id ?? existing.order_id ?? undefined, []);

        if (dto.menu_items) await this.prisma.menuItem.deleteMany({ where: { menu_id: id } });
        const linkedId = dto.order_id === null ? undefined : dto.order_id ?? existing.order_id ?? undefined;
        const linkedOrder = linkedId ? await this.prisma.order.findUnique({ where: { id: linkedId }, select: { order_type: true } }) : null;
        return this.prisma.menu.update({
            where: { id },
            data: {
                customer_id: dto.customer_id,
                name: dto.name,
                mobile: dto.mobile,
                mobile2: dto.mobile2,
                address: dto.address,
                description: dto.description,
                date: dto.date ? new Date(dto.date) : undefined,
                order_id: dto.order_id === null ? null : dto.order_id,
                ...(dto.order_id !== undefined ? { status: linkedOrder && linkedOrder.order_type !== OrderType.quotation ? MenuStatus.IN_PROGRESS : MenuStatus.NEW } : {}),
                menu_items: dto.menu_items ? { create: dto.menu_items.map((item) => this.toItem(item)) } : undefined,
            },
            include: { menu_items: true },
        });
    }

    async remove(id: string) {
        this.validateObjectId(id);
        const existing = await this.prisma.menu.findUnique({ where: { id } });
        if (!existing) throw new NotFoundException(`Menu "${id}" not found`);
        await this.prisma.menuItem.deleteMany({ where: { menu_id: id } });
        await this.prisma.menu.delete({ where: { id } });
        return { message: `Menu ${existing.menu_code} deleted` };
    }

    private toItem(item: MenuItemDto) {
        const subcategory_id = item.subcategory_id ?? item.subtegory_id;
        if (!subcategory_id) throw new BadRequestException('A sub-category is required for every menu item');
        return { category_id: item.category_id, subcategory_id, description: item.description?.trim() ?? '' };
    }

    private async validateReferences(customerId: string | undefined, orderId: string | undefined, items: MenuItemDto[]) {
        if (customerId && !await this.prisma.customer.findUnique({ where: { id: customerId }, select: { id: true } })) {
            throw new NotFoundException(`Customer "${customerId}" not found`);
        }
        if (orderId && !await this.prisma.order.findUnique({ where: { id: orderId }, select: { id: true } })) {
            throw new NotFoundException(`Order or quotation "${orderId}" not found`);
        }
        for (const item of items) {
            const subcategoryId = item.subcategory_id ?? item.subtegory_id;
            if (!subcategoryId) throw new BadRequestException('A sub-category is required for every menu item');
            const subcategory = await this.prisma.subCategory.findFirst({
                where: { id: subcategoryId, category_id: item.category_id }, select: { id: true },
            });
            if (!subcategory) throw new BadRequestException('Each sub-category must belong to its selected category');
        }
    }

    private async nextMenuCode(): Promise<string> {
        const sequenceId = 'menus';
        try {
            const counter = await this.prisma.menuSequence.update({ where: { id: sequenceId }, data: { sequence: { increment: 1 } } });
            return `MENU-${String(counter.sequence).padStart(4, '0')}`;
        } catch (error: any) {
            if (error?.code !== 'P2025') throw error;
        }
        const existing = await this.prisma.menu.findMany({ select: { menu_code: true } });
        const max = existing.reduce((current, menu) => {
            const match = /^MENU-(\d+)$/i.exec(menu.menu_code);
            return match ? Math.max(current, Number(match[1])) : current;
        }, 0);
        try {
            const counter = await this.prisma.menuSequence.create({ data: { id: sequenceId, sequence: max + 1 } });
            return `MENU-${String(counter.sequence).padStart(4, '0')}`;
        } catch (error: any) {
            if (error?.code !== 'P2002') throw error;
            const counter = await this.prisma.menuSequence.update({ where: { id: sequenceId }, data: { sequence: { increment: 1 } } });
            return `MENU-${String(counter.sequence).padStart(4, '0')}`;
        }
    }

    private validateObjectId(id: string) {
        if (!/^[a-fA-F0-9]{24}$/.test(id)) throw new BadRequestException(`"${id}" is not a valid MongoDB ObjectId`);
    }
}
