import { applyDecorators } from '@nestjs/common';
import { ApiProperty } from '@nestjs/swagger';
import { IsEnum, IsIn, IsOptional } from 'class-validator';
import { SortDir } from '@common/enums/page';

/** Decorates a list's `sort` field with its own enum of column keys (IC28). */
export const SortBy = (keys: readonly string[], fallback: string) =>
    applyDecorators(
        ApiProperty({ required: false, enum: keys, default: fallback }),
        IsOptional(),
        IsIn(keys),
    );

export const SortDirection = (fallback: SortDir) =>
    applyDecorators(
        ApiProperty({ required: false, enum: SortDir, default: fallback }),
        IsOptional(),
        IsEnum(SortDir),
    );
