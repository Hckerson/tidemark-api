import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class ApiErrorDto {
    @ApiProperty({ type: 'integer' })
    statusCode: number;

    @ApiProperty()
    message: string;

    @ApiProperty()
    error: string;

    @ApiProperty({ format: 'date-time' })
    timestamp: string;

    @ApiPropertyOptional({
        description:
            'Validation messages keyed by field path (dot-separated for nested fields); present on 422 validation failures',
        type: 'object',
        additionalProperties: { type: 'array', items: { type: 'string' } },
    })
    errors?: Record<string, string[]>;
}
