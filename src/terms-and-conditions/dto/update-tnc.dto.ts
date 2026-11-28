import { PartialType } from '@nestjs/mapped-types';
import { CreateTncDto } from './create-tnc.dto';

export class UpdateTncDto extends PartialType(CreateTncDto) {}
