import { DAY_MS } from '@common/enums/workspace';

const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export const dayIn = (timeZone: string, at = new Date()): string =>
    new Intl.DateTimeFormat('en-CA', {
        timeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
    }).format(at);

export const addDays = (day: string, days: number): string =>
    new Date(Date.parse(day) + days * DAY_MS).toISOString().slice(0, 10);

export const daysInclusive = (from: string, to: string): number =>
    Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS) + 1;

export const isCalendarDay = (value: string): boolean =>
    DAY_PATTERN.test(value) &&
    !Number.isNaN(Date.parse(value)) &&
    new Date(Date.parse(value)).toISOString().startsWith(value);

export const toDbDate = (day: string): Date => new Date(`${day}T00:00:00.000Z`);

export const fromDbDate = (date: Date): string =>
    date.toISOString().slice(0, 10);
