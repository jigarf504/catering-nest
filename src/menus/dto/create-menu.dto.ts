import { Type } from 'class-transformer';
import { ArrayMinSize, IsArray, IsDateString, IsMongoId, IsOptional, IsString, MaxLength, ValidateNested } from 'class-validator';
import { MenuItemDto } from './menu-item.dto';

export class CreateMenuDto {
    @IsMongoId()
    customer_id: string;

    @IsString()
    @MaxLength(150)
    name: string;

    @IsString()
    @MaxLength(30)
    mobile: string;

    @IsOptional()
    @IsString()
    @MaxLength(30)
    mobile2?: string;

    @IsString()
    @MaxLength(500)
    address: string;

    @IsString()
    @MaxLength(5000)
    description: string;

    @IsDateString()
    date: string;

    @IsOptional()
    @IsMongoId()
    order_id?: string | null;

    @IsArray()
    @ArrayMinSize(1)
    @ValidateNested({ each: true })
    @Type(() => MenuItemDto)
    menu_items: MenuItemDto[];
}
