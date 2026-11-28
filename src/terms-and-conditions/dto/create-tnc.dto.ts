import {
    IsBoolean,
    IsEnum,
    IsInt,
    IsNotEmpty,
    IsOptional,
    IsString,
    MaxLength,
    Min,
} from 'class-validator';
import { TncType } from '@prisma/client';

export class CreateTncDto {
    @IsString()
    @IsNotEmpty()
    @MaxLength(2000)
    description: string;

    @IsEnum(TncType)
    type: TncType;

    @IsOptional()
    @IsBoolean()
    is_active?: boolean;

    @IsOptional()
    @IsInt()
    @Min(0)
    sort_order?: number;
}
