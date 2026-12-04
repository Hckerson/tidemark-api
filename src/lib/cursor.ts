/** Opaque page cursors: an offset into a list sorted in memory, or a keyset (value, id). */
export const encodeOffset = (offset: number): string =>
    Buffer.from(`o:${offset}`).toString('base64url');

export const decodeOffset = (cursor?: string): number => {
    const [kind, value] = Buffer.from(cursor ?? '', 'base64url')
        .toString('utf8')
        .split(':');
    const offset = Number(value);
    return kind === 'o' && Number.isInteger(offset) && offset >= 0 ? offset : 0;
};

/** Sorts by `key` then id in the same direction; nulls always last. */
export const sortRows =
    <T extends { id: string }>(key: keyof T, dir: 'asc' | 'desc') =>
    (a: T, b: T): number => {
        const [x, y] = [a[key], b[key]];
        if (x === null || y === null)
            return x === y ? a.id.localeCompare(b.id) : x === null ? 1 : -1;
        const diff =
            typeof x === 'number' && typeof y === 'number'
                ? x - y
                : String(x).localeCompare(String(y));
        const order = diff || a.id.localeCompare(b.id);
        return dir === 'asc' ? order : -order;
    };
