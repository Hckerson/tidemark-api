import {
    HttpStatus,
    UnprocessableEntityException,
    ValidationPipe,
    type ValidationError,
} from '@nestjs/common';

export type FieldErrors = Record<string, string[]>;

export const fieldErrorsOf = (
    errors: ValidationError[],
    parent = '',
    into: FieldErrors = {},
): FieldErrors => {
    for (const error of errors) {
        const path = parent ? `${parent}.${error.property}` : error.property;
        if (error.constraints) {
            into[path] = Object.values(error.constraints);
        }
        if (error.children?.length) fieldErrorsOf(error.children, path, into);
    }
    return into;
};

export const validationPipe = new ValidationPipe({
    whitelist: true,
    transform: true,
    forbidNonWhitelisted: true,
    errorHttpStatusCode: HttpStatus.UNPROCESSABLE_ENTITY,
    exceptionFactory: (errors) => {
        const fieldErrors = fieldErrorsOf(errors);
        return new UnprocessableEntityException({
            message: Object.values(fieldErrors).flat(),
            errors: fieldErrors,
        });
    },
});
