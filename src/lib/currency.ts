const CURRENCIES = new Set(Intl.supportedValuesOf('currency'));

export const isCurrency = (value: string): boolean => CURRENCIES.has(value);

export const currencyExponent = (currency: string): number =>
    new Intl.NumberFormat('en', {
        style: 'currency',
        currency,
    }).resolvedOptions().maximumFractionDigits ?? 2;
