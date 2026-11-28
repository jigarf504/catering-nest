import {
    BadRequestException,
    Injectable,
    NotFoundException,
} from '@nestjs/common';
import { TncType } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CreateTncDto } from './dto/create-tnc.dto';
import { UpdateTncDto } from './dto/update-tnc.dto';

@Injectable()
export class TermsAndConditionsService {
    constructor(private readonly prisma: PrismaService) {}

    /** Create a new T&C record. */
    async create(dto: CreateTncDto) {
        return this.prisma.termsAndConditions.create({
            data: {
                description: dto.description,
                type: dto.type,
                is_active: dto.is_active ?? true,
                sort_order: dto.sort_order ?? 0,
            },
        });
    }

    /**
     * Return all T&C records, optionally filtered by type and/or is_active.
     * Always sorted by sort_order ASC, then createdAt ASC.
     */
    async findAll(query: { type?: string; is_active?: string } = {}) {
        const where: any = {};

        if (query.type) {
            const validTypes: string[] = Object.values(TncType);
            if (!validTypes.includes(query.type)) {
                throw new BadRequestException(
                    `Invalid type "${query.type}". Must be one of: ${validTypes.join(', ')}`,
                );
            }
            where.type = query.type as TncType;
        }

        if (query.is_active !== undefined) {
            where.is_active = query.is_active === 'true';
        }

        return this.prisma.termsAndConditions.findMany({
            where,
            orderBy: [{ sort_order: 'asc' }, { createdAt: 'asc' }],
        });
    }

    /** Return a single T&C record by MongoDB ObjectId. */
    async findOne(id: string) {
        this.validateObjectId(id);

        const record = await this.prisma.termsAndConditions.findUnique({
            where: { id },
        });

        if (!record) {
            throw new NotFoundException(`Terms & Conditions with ID "${id}" not found`);
        }

        return record;
    }

    /** Update a T&C record. */
    async update(id: string, dto: UpdateTncDto) {
        this.validateObjectId(id);

        const existing = await this.prisma.termsAndConditions.findUnique({ where: { id } });
        if (!existing) {
            throw new NotFoundException(`Terms & Conditions with ID "${id}" not found`);
        }

        return this.prisma.termsAndConditions.update({
            where: { id },
            data: dto,
        });
    }

    /** Toggle is_active status. */
    async toggleStatus(id: string, is_active: boolean) {
        this.validateObjectId(id);

        const existing = await this.prisma.termsAndConditions.findUnique({ where: { id } });
        if (!existing) {
            throw new NotFoundException(`Terms & Conditions with ID "${id}" not found`);
        }

        return this.prisma.termsAndConditions.update({
            where: { id },
            data: { is_active },
        });
    }

    /** Delete a T&C record. */
    async remove(id: string) {
        this.validateObjectId(id);

        const existing = await this.prisma.termsAndConditions.findUnique({ where: { id } });
        if (!existing) {
            throw new NotFoundException(`Terms & Conditions with ID "${id}" not found`);
        }

        await this.prisma.termsAndConditions.delete({ where: { id } });

        return { message: `Terms & Conditions with ID "${id}" has been deleted` };
    }

    private validateObjectId(id: string): void {
        if (!/^[a-fA-F0-9]{24}$/.test(id)) {
            throw new BadRequestException(`"${id}" is not a valid MongoDB ObjectId`);
        }
    }
}
