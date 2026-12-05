import { BadRequestException, Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Patch, Post, Query } from '@nestjs/common';
import { MenuStatus, Role } from '@prisma/client';
import { Roles } from '../auth/decorators/roles.decorator';
import { CreateMenuDto } from './dto/create-menu.dto';
import { UpdateMenuDto } from './dto/update-menu.dto';
import { MenusService } from './menus.service';

@Controller('api/menus')
export class MenusController {
    constructor(private readonly menus: MenusService) {}

    @Post() @Roles(Role.ADMIN) @HttpCode(HttpStatus.CREATED)
    create(@Body() dto: CreateMenuDto) { return this.menus.create(dto); }

    @Get() @HttpCode(HttpStatus.OK)
    findAll(
        @Query('page') page?: string,
        @Query('limit') limit?: string,
        @Query('search') search?: string,
        @Query('order_id') order_id?: string,
        @Query('status') status?: string,
        @Query('date_from') date_from?: string,
        @Query('date_to') date_to?: string,
        @Query('linked') linked?: string,
        @Query('sort_by') sort_by?: string,
        @Query('sort_order') sort_order?: string,
    ) {
        return this.menus.findAll({ page, limit, search, order_id, status, date_from, date_to, linked, sort_by, sort_order });
    }

    @Get(':id') @HttpCode(HttpStatus.OK)
    findOne(@Param('id') id: string) { return this.menus.findOne(id); }

    @Patch(':id') @Roles(Role.ADMIN) @HttpCode(HttpStatus.OK)
    update(@Param('id') id: string, @Body() dto: UpdateMenuDto) { return this.menus.update(id, dto); }

    @Patch(':id/status') @Roles(Role.ADMIN) @HttpCode(HttpStatus.OK)
    setStatus(@Param('id') id: string, @Body('status') status: MenuStatus) {
        if (!Object.values(MenuStatus).includes(status)) throw new BadRequestException('Invalid menu status');
        return this.menus.setStatus(id, status);
    }

    @Delete(':id') @Roles(Role.ADMIN) @HttpCode(HttpStatus.OK)
    remove(@Param('id') id: string) { return this.menus.remove(id); }
}
