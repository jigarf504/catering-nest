import { Type } from 'class-transformer';
import { IsArray, IsDateString, IsMongoId, IsOptional, IsString, Matches, MaxLength, ValidateNested } from 'class-validator';
import { MenuItemDto } from './menu-item.dto';

export class CreateMenuDto {
    @IsOptional()
    @IsMongoId()
    customer_id?: string | null;

    @IsString()
    @Matches(/\S/)
    @MaxLength(150)
    name: string;

    @IsString()
    @Matches(/\S/)
    @MaxLength(30)
    mobile: string;

    @IsOptional()
    @IsString()
    @MaxLength(30)
    mobile2?: string;

    @IsString()
    @Matches(/\S/)
    @MaxLength(500)
    address: string;

    @IsString()
    @Matches(/\S/)
    @MaxLength(5000)
    description: string;

    @IsDateString()
    date: string;

    @IsOptional()
    @IsMongoId()
    order_id?: string | null;

    @IsOptional()
    @IsArray()
    @ValidateNested({ each: true })
    @Type(() => MenuItemDto)
    menu_items?: MenuItemDto[];
}
