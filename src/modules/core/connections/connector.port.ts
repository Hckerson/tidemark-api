import type {
    AdChannel,
    ConnectionKind,
    ConnectionProvider,
} from 'generated/prisma/enums';
import type { ConnectorErrorCode } from '@common/enums/connections';
import type { CampaignNode, SpendRow } from '@common/interfaces/spend';

export type * from '@common/interfaces/spend';

export const CONNECTORS = Symbol('CONNECTORS');

export interface Grant {
    secret: string;
    grantedScopes: string[];
    expiresAt: string | null;
}

export interface ProviderAccount {
    externalId: string;
    name: string;
    currency: string;
    timezone: string;
}

export interface DateRange {
    from: string;
    to: string;
}

export interface Connector {
    provider: ConnectionProvider;
    kinds: readonly ConnectionKind[];
    channel: AdChannel | null;
    consent: 'OAUTH' | 'NONE';
    label: string;
    requiredScopes: readonly string[];
    supportsPkce: boolean;
    maxBackfillDays: number;
    authorizeUrl?(input: {
        state: string;
        redirectUri: string;
        codeChallenge?: string;
    }): URL;
    exchangeCode?(input: {
        code: string;
        redirectUri: string;
        codeVerifier?: string;
    }): Promise<Grant>;
    listAccounts?(grant: Grant): Promise<ProviderAccount[]>;
    structure?(grant: Grant, accountId: string): Promise<CampaignNode[]>;
    spend?(
        grant: Grant,
        accountId: string,
        range: DateRange,
    ): Promise<SpendRow[]>;
}

export class ConnectorError extends Error {
    constructor(
        readonly code: ConnectorErrorCode,
        readonly retryAfterSeconds?: number,
    ) {
        super(code);
    }
}
