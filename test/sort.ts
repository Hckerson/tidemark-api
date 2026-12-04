/** Sorts like a Prisma `orderBy` array of single-key objects. */
export const byOrder =
    <T>(order: Record<string, 'asc' | 'desc'>[]) =>
    (a: T, b: T): number => {
        for (const clause of order) {
            const [key, dir] = Object.entries(clause)[0];
            const [x, y] = [a[key as keyof T], b[key as keyof T]];
            const numeric = (v: unknown) =>
                v instanceof Date
                    ? v.getTime()
                    : typeof v === 'number' || typeof v === 'bigint'
                      ? Number(v)
                      : null;
            const [nx, ny] = [numeric(x), numeric(y)];
            const diff =
                nx !== null && ny !== null
                    ? nx - ny
                    : String(x ?? '').localeCompare(String(y ?? ''));
            if (diff) return dir === 'asc' ? diff : -diff;
        }
        return 0;
    };
