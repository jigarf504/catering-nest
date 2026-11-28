import {
    Body,
    Controller,
    Delete,
    Get,
    HttpCode,
    HttpStatus,
    Param,
    Patch,
    Post,
    Query,
} from '@nestjs/common';
import { Role } from '@prisma/client';
import { Roles } from '../auth/decorators/roles.decorator';
import { CreateTncDto } from './dto/create-tnc.dto';
import { ToggleStatusDto } from './dto/toggle-status.dto';
import { UpdateTncDto } from './dto/update-tnc.dto';
import { TermsAndConditionsService } from './terms-and-conditions.service';

@Controller('terms-and-conditions')
export class TermsAndConditionsController {
    constructor(private readonly service: TermsAndConditionsService) {}

    /** POST /terms-and-conditions */
    @Post()
    @Roles(Role.ADMIN)
    @HttpCode(HttpStatus.CREATED)
    create(@Body() dto: CreateTncDto) {
        return this.service.create(dto);
    }

    /** GET /terms-and-conditions?type=ORDER&is_active=true */
    @Get()
    @HttpCode(HttpStatus.OK)
    findAll(
        @Query('type') type?: string,
        @Query('is_active') is_active?: string,
    ) {
        return this.service.findAll({ type, is_active });
    }

    /** GET /terms-and-conditions/:id */
    @Get(':id')
    @HttpCode(HttpStatus.OK)
    findOne(@Param('id') id: string) {
        return this.service.findOne(id);
    }

    /** PATCH /terms-and-conditions/:id */
    @Patch(':id')
    @Roles(Role.ADMIN)
    @HttpCode(HttpStatus.OK)
    update(@Param('id') id: string, @Body() dto: UpdateTncDto) {
        return this.service.update(id, dto);
    }

    /** PATCH /terms-and-conditions/:id/status */
    @Patch(':id/status')
    @Roles(Role.ADMIN)
    @HttpCode(HttpStatus.OK)
    toggleStatus(@Param('id') id: string, @Body() dto: ToggleStatusDto) {
        return this.service.toggleStatus(id, dto.is_active);
    }

    /** DELETE /terms-and-conditions/:id */
    @Delete(':id')
    @Roles(Role.ADMIN)
    @HttpCode(HttpStatus.OK)
    remove(@Param('id') id: string) {
        return this.service.remove(id);
    }
}
