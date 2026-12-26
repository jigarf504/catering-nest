import { IsMongoId, IsOptional, IsString, MaxLength } from 'class-validator';

export class MenuItemDto {
    @IsMongoId()
    category_id: string;

    @IsOptional()
    @IsMongoId()
    subcategory_id?: string;

    // Accept the spelling used by older clients while storing the canonical field.
    @IsOptional()
    @IsMongoId()
    subtegory_id?: string;

    @IsOptional()
    @IsString()
    @MaxLength(5000)
    description?: string;
}
