import { createHash, randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
    AdChannel,
    ConnectionKind,
    ConnectionProvider,
    DeliveryStatus,
} from 'generated/prisma/enums';
import {
    ConnectorErrorCode,
    SANDBOX_RETRY_AFTER_SECONDS,
    HISTORY_WINDOW_DAYS,
} from '@common/enums/connections';
import { addDays, daysInclusive } from '@lib/calendar-day';
import {
    ConnectorError,
    type CampaignNode,
    type Connector,
    type DateRange,
    type Grant,
    type ProviderAccount,
    type SpendRow,
} from './connector.port';

export const pkceChallenge = (verifier: string) =>
    createHash('sha256').update(verifier).digest('base64url');

const SANDBOX_SCOPES = ['accounts.read', 'reporting.read'] as const;

const SANDBOX_ACCOUNTS: ProviderAccount[] = [
    {
        externalId: 'sbx-1001',
        name: 'Sandbox Retail UK',
        currency: 'GBP',
        timezone: 'Europe/London',
    },
    {
        externalId: 'sbx-1002',
        name: 'Sandbox Brand US',
        currency: 'USD',
        timezone: 'America/New_York',
    },
    {
        externalId: 'sbx-1003',
        name: 'Sandbox Search EU',
        currency: 'EUR',
        timezone: 'Europe/Berlin',
    },
];

const SANDBOX_TREE = [1, 2].map((c) => ({
    externalId: `cmp-${c}`,
    name: `Sandbox campaign ${c}`,
    status: DeliveryStatus.ACTIVE,
    adGroups: [1, 2].map((g) => ({
        externalId: `grp-${c}${g}`,
        name: `Ad group ${c}.${g}`,
        status: DeliveryStatus.ACTIVE,
        ads: [1, 2].map((a) => ({
            externalId: `ad-${c}${g}${a}`,
            name: `Ad ${c}.${g}.${a}`,
            status: DeliveryStatus.ACTIVE,
        })),
    })),
})) satisfies CampaignNode[];

const pseudoSpend = (seed: string) =>
    BigInt(
        500 +
            (createHash('sha256').update(seed).digest().readUInt16BE(0) % 5000),
    );

export enum SandboxDecision {
    ALLOW = 'allow',
    DENY = 'deny',
    PARTIAL = 'partial',
}

/** Development and test only: a fake ad platform with a real consent round trip. */
@Injectable()
export class SandboxConnector implements Connector {
    readonly provider = ConnectionProvider.SANDBOX;
    readonly kinds = [ConnectionKind.AD_ACCOUNT];
    readonly channel = AdChannel.OTHER;
    readonly consent = 'OAUTH';
    readonly label = 'Sandbox Ads';
    readonly requiredScopes = SANDBOX_SCOPES;
    readonly supportsPkce = true;
    readonly maxBackfillDays = HISTORY_WINDOW_DAYS;
    /** Test hook: the next sync of an account fails with this code. */
    readonly faults = new Map<string, ConnectorErrorCode>();

    authorizeUrl({
        state,
        redirectUri,
        codeChallenge,
    }: {
        state: string;
        redirectUri: string;
        codeChallenge?: string;
    }) {
        const url = new URL(redirectUri.replace(/\/callback$/, '/authorize'));
        url.search = new URLSearchParams({
            state,
            redirect_uri: redirectUri,
            code_challenge: codeChallenge ?? '',
        }).toString();
        return url;
    }

    /** The provider's side of consent: where its consent screen sends the person back. */
    decide(
        decision: SandboxDecision,
        query: { state: string; redirect_uri: string; code_challenge: string },
    ): URL {
        const url = new URL(query.redirect_uri);
        url.searchParams.set('state', query.state);
        if (decision === SandboxDecision.DENY) {
            url.searchParams.set('error', 'access_denied');
            return url;
        }
        const scopes =
            decision === SandboxDecision.PARTIAL
                ? SANDBOX_SCOPES.slice(0, 1)
                : SANDBOX_SCOPES;
        url.searchParams.set(
            'code',
            Buffer.from(
                JSON.stringify({ scopes, challenge: query.code_challenge }),
            ).toString('base64url'),
        );
        return url;
    }

    exchangeCode({
        code,
        codeVerifier,
    }: {
        code: string;
        codeVerifier?: string;
    }): Promise<Grant> {
        const { scopes, challenge } = JSON.parse(
            Buffer.from(code, 'base64url').toString('utf8'),
        ) as { scopes: string[]; challenge: string };
        if (!codeVerifier || pkceChallenge(codeVerifier) !== challenge) {
            return Promise.reject(
                new ConnectorError(ConnectorErrorCode.PERMISSION),
            );
        }
        return Promise.resolve({
            secret: JSON.stringify({ token: randomBytes(16).toString('hex') }),
            grantedScopes: scopes,
            expiresAt: null,
        });
    }

    listAccounts(): Promise<ProviderAccount[]> {
        return Promise.resolve(SANDBOX_ACCOUNTS);
    }

    structure(_grant: Grant, accountId: string): Promise<CampaignNode[]> {
        return this.guard(accountId, () => SANDBOX_TREE);
    }

    spend(
        _grant: Grant,
        accountId: string,
        { from, to }: DateRange,
    ): Promise<SpendRow[]> {
        return this.guard(accountId, () =>
            Array.from({ length: daysInclusive(from, to) }, (_, i) =>
                addDays(from, i),
            ).flatMap((date) =>
                SANDBOX_TREE.flatMap((c) => c.adGroups)
                    .flatMap((g) => g.ads)
                    .map((ad) => ({
                        adExternalId: ad.externalId,
                        date,
                        spendMinor: pseudoSpend(
                            `${accountId}${ad.externalId}${date}`,
                        ),
                        impressions: 1000,
                        clicks: 20,
                    })),
            ),
        );
    }

    private guard<T>(accountId: string, run: () => T): Promise<T> {
        const fault = this.faults.get(accountId);
        if (fault) {
            this.faults.delete(accountId);
            return Promise.reject(
                new ConnectorError(
                    fault,
                    fault === ConnectorErrorCode.RATE_LIMITED
                        ? SANDBOX_RETRY_AFTER_SECONDS
                        : undefined,
                ),
            );
        }
        return Promise.resolve(run());
    }
}

/** Manual connections: spend arrives as uploaded files, never from a provider. */
@Injectable()
export class CsvConnector implements Connector {
    readonly provider = ConnectionProvider.CSV;
    readonly kinds = [ConnectionKind.AD_ACCOUNT, ConnectionKind.SALE_SOURCE];
    readonly channel = null;
    readonly consent = 'NONE';
    readonly label = 'Upload a file';
    readonly requiredScopes = [];
    readonly supportsPkce = false;
    readonly maxBackfillDays = HISTORY_WINDOW_DAYS;
}

@Injectable()
export class IngestConnector implements Connector {
    readonly provider = ConnectionProvider.INGEST_API;
    readonly kinds = [ConnectionKind.SALE_SOURCE];
    readonly channel = null;
    readonly consent = 'NONE';
    readonly label = 'Send orders from your systems';
    readonly requiredScopes = [];
    readonly supportsPkce = false;
    readonly maxBackfillDays = HISTORY_WINDOW_DAYS;
}
