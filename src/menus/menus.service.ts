import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { CreateMenuDto } from './dto/create-menu.dto';
import { UpdateMenuDto } from './dto/update-menu.dto';
import { MenuItemDto } from './dto/menu-item.dto';

@Injectable()
export class MenusService {
    constructor(private readonly prisma: PrismaService) {}

    async create(dto: CreateMenuDto) {
        await this.validateReferences(dto.customer_id, dto.order_id ?? undefined, dto.menu_items);
        const menu_code = await this.nextMenuCode();
        return this.prisma.menu.create({
            data: {
                menu_code,
                customer_id: dto.customer_id,
                name: dto.name,
                mobile: dto.mobile,
                mobile2: dto.mobile2,
                address: dto.address,
                date: new Date(dto.date),
                order_id: dto.order_id,
                menu_items: { create: dto.menu_items.map((item) => this.toItem(item)) },
            },
            include: { menu_items: true },
        });
    }

    findAll() {
        return this.prisma.menu.findMany({ orderBy: { createdAt: 'desc' }, include: { menu_items: true } });
    }

    async findOne(id: string) {
        this.validateObjectId(id);
        const menu = await this.prisma.menu.findUnique({ where: { id }, include: { menu_items: true } });
        if (!menu) throw new NotFoundException(`Menu "${id}" not found`);
        return menu;
    }

    async update(id: string, dto: UpdateMenuDto) {
        this.validateObjectId(id);
        const existing = await this.prisma.menu.findUnique({ where: { id } });
        if (!existing) throw new NotFoundException(`Menu "${id}" not found`);

        const customerId = dto.customer_id ?? existing.customer_id;
        if (dto.menu_items) await this.validateReferences(customerId, dto.order_id === null ? undefined : dto.order_id ?? existing.order_id ?? undefined, dto.menu_items);
        else if (dto.customer_id || dto.order_id) await this.validateReferences(customerId, dto.order_id ?? existing.order_id ?? undefined, []);

        if (dto.menu_items) await this.prisma.menuItem.deleteMany({ where: { menu_id: id } });
        return this.prisma.menu.update({
            where: { id },
            data: {
                customer_id: dto.customer_id,
                name: dto.name,
                mobile: dto.mobile,
                mobile2: dto.mobile2,
                address: dto.address,
                date: dto.date ? new Date(dto.date) : undefined,
                order_id: dto.order_id === null ? null : dto.order_id,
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
        return { category_id: item.category_id, subcategory_id, description: item.description.trim() };
    }

    private async validateReferences(customerId: string, orderId: string | undefined, items: MenuItemDto[]) {
        if (!await this.prisma.customer.findUnique({ where: { id: customerId }, select: { id: true } })) {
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
            if (!item.description?.trim()) throw new BadRequestException('Menu item description is required');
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
