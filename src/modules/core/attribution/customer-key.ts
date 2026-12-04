import { createHmac } from 'node:crypto';

export interface CustomerRef {
    email?: string | null;
    id?: string | null;
}

export const normaliseCustomer = ({
    email,
    id,
}: CustomerRef): string | null => {
    const trimmedEmail = email?.trim().toLowerCase();
    if (trimmedEmail) return `email:${trimmedEmail}`;
    const trimmedId = id?.trim();
    return trimmedId ? `id:${trimmedId}` : null;
};

/** A per-workspace HMAC, so one shopper can't be joined across workspaces (A18). */
export const customerKey = (
    secret: string,
    workspaceId: string,
    customer: CustomerRef,
): string | null => {
    const normalised = normaliseCustomer(customer);
    return normalised
        ? createHmac('sha256', secret)
              .update(`${workspaceId}\u0000${normalised}`)
              .digest('hex')
        : null;
};
