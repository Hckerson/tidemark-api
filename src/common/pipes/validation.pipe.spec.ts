import type { ValidationError } from '@nestjs/common';
import { fieldErrorsOf } from './validation.pipe';

const failure = (
    property: string,
    constraints?: Record<string, string>,
    children: ValidationError[] = [],
): ValidationError => ({ property, constraints, children });

describe('fieldErrorsOf', () => {
    it('keys every message by its field, nested fields by dotted path', () => {
        const errors = fieldErrorsOf([
            failure('email', { isEmail: 'email must be an email' }),
            failure('address', undefined, [
                failure('postcode', {
                    isNotEmpty: 'postcode should not be empty',
                    maxLength: 'postcode is too long',
                }),
            ]),
        ]);

        expect(errors).toEqual({
            email: ['email must be an email'],
            'address.postcode': [
                'postcode should not be empty',
                'postcode is too long',
            ],
        });
    });

    it('answers an empty map when nothing failed', () => {
        expect(fieldErrorsOf([])).toEqual({});
    });
});
