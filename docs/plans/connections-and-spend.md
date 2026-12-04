# Connections and Spend — Tidemark API (S3)

Status: **Approved 2026-12-03**. Being built in S3. The job runner is pg-boss (decision 6); it sits behind the `SyncQueue` port.

Extends [domain.md](domain.md) phase 2 (`AdAccount`, the campaign hierarchy, `SpendDaily`, CSV spend import) and sits on [workspace-roles.md](workspace-roles.md) (`WorkspaceGuard`, `can()`, `AuditService`). It covers the S3 backend in Phase 8 §4: connection states (BR09), OAuth start and callback, backfill progress, reconnect, pause, disconnect, and the conversion source connection (BR06). Rules cited as BRxx are in `../frontend/generated/design-os/phase-1-product-vision.md`; ICxx are in `phase-6-interaction-contracts.md`; PGxx are in `phase-4-page-blueprints.md`.

**No third-party API in S3.** Real ad platforms and commerce sources plug into one provider-neutral port (§4) later. S3 and S4 run end to end on two built-in providers:

- `CSV`: a spend file uploaded to a manual connection.
- `SANDBOX`: a fake provider that runs the full consent round trip, account choice, backfill and every failure path against generated data. It is off in production.

No SDK is installed.

## 1. Model

| Model | Holds | Key fields and constraints |
| --- | --- | --- |
| `Connection` | An ad account or a sale source linked to a workspace. This replaces domain.md's `AdAccount`, because PG32 lists both kinds with the same states and actions. | `workspaceId`, `kind` (`AD_ACCOUNT`, `SALE_SOURCE`), `provider` (`SANDBOX`, `CSV`; real providers join in §9), `channel` (`META`, `GOOGLE_ADS`, `TIKTOK`, `LINKEDIN`, `MICROSOFT_ADS`, `OTHER`; null for sale sources), `externalAccountId`, `name`, `currency` ISO 4217, `timezone` IANA (the account's reporting day), `status` (§2), `statusReason` code, `credentialId` nullable, `createdById`, `backfillFrom`, `lastSyncedAt`, `lastSucceededAt`, `disconnectedAt`, `purgeAfter`. Unique (`workspaceId`, `provider`, `externalAccountId`) while not Disconnected (a partial index in raw SQL). |
| `ProviderCredential` | One consent grant, which can back several connections chosen from the same login | `workspaceId`, `provider`, `secret` (AES-256-GCM ciphertext, nonce and tag), `keyId` for rotation, `scopes`, `expiresAt`, `grantedById`. No endpoint or DTO ever returns it. |
| `SyncRun` | One unit of work on a connection: backfill, scheduled sync, re-sync or import | `connectionId`, `workspaceId`, `kind` (`BACKFILL`, `SCHEDULED`, `RESYNC`, `IMPORT`), `status` (`QUEUED`, `RUNNING`, `SUCCEEDED`, `FAILED`), `from`, `to`, `daysTotal`, `daysDone`, `rowsUpserted`, `errorCode`, `requestedById`, `startedAt`, `finishedAt`. At most one `QUEUED` or `RUNNING` run per connection (a partial unique index). |
| `Campaign` → `AdGroup` → `Ad` | The platform hierarchy. A Meta ad set and a Google ad group both map to `AdGroup`. | `workspaceId`, `connectionId`, `externalId`, `name`, `status` (`ACTIVE`, `PAUSED`, `ENDED`); unique (`connectionId`, `externalId`) per level |
| `SpendDaily` | The fact table: one row per ad per account day | `workspaceId`, `adId`, `date` (a DATE in the connection's timezone), `spendMinor` BigInt, `currency`, `impressions`, `clicks`, `provisional` (the last 7 days, A19), `syncRunId`; unique (`adId`, `date`) |
| `SpendImport` | One uploaded CSV file | `workspaceId`, `connectionId`, `syncRunId`, `uploadedById`, `filename`, `sha256`, `rows`, `rowsUpserted`, `errors` json (line, column, message) |
| `Workspace.conversionSourceId` | The sale source used for de-duplication (BR06) | nullable → `Connection` with `kind = SALE_SOURCE` |

**The consent attempt stays in the cache, not a table.** It reuses the CacheService pattern from the reset tokens: it is one-time, carries a TTL and is consumed with GETDEL. The key is the SHA-256 of `state`. The value holds the workspace, the user, the provider, the PKCE verifier, the reconnect target, the return path and, after the callback, the encrypted grant. It lives for `OAUTH_ATTEMPT_TIMEOUT` (10 minutes, IC37). An abandoned attempt simply disappears, so a failure never leaves a half-created connection.

**Money.** `spendMinor` is BigInt in the database and a JSON number in the API (safe up to 9×10¹⁵). Spend stays in the account's currency. Conversion into the workspace's reporting currency (BR22) belongs to S4, after the A13 rate source is chosen.

**Sales are out of scope here.** Sales, touchpoints and attribution (domain.md phases 3 and 4) get their own plan before S4. This plan gives them the `SALE_SOURCE` connection and the conversion source switch.

## 2. Connection states (BR09, BC6)

| Status | Entered when | Leaves to |
| --- | --- | --- |
| `CONNECTING` | Accounts are chosen and the rows are written | `BACKFILLING` once the first run is queued |
| `BACKFILLING` | History is importing (`SyncRun` of kind `BACKFILL`) | `HEALTHY` on success; `ERROR` or `EXPIRED` on a refusal |
| `HEALTHY` | The last scheduled sync succeeded | `DELAYED`, `EXPIRED`, `ERROR`, `PAUSED`, `DISCONNECTED` |
| `DELAYED` | **Computed on read, not stored.** Shown when the stored status is `HEALTHY` and `lastSucceededAt` is older than 6 hours (A16). One function, `effectiveStatus()`, serves the API, pacing (BR10) and PG13. | Back to `HEALTHY` on the next success |
| `PAUSED` | A manager paused it. Syncing stops and history stays. | `HEALTHY` or `DELAYED` on resume, with a catch-up sync queued |
| `EXPIRED` | The provider reports that authorisation lapsed or was revoked | `BACKFILLING` (filling the gap) through reconnect |
| `ERROR` | The provider refuses for another reason: a permission was removed or the account closed. `statusReason` carries the code PG32 explains. | `HEALTHY` after a successful re-sync or reconnect |
| `DISCONNECTED` | A manager removed it (IC20 confirms first). Syncing stops; `purgeAfter` = now + 30 days (BR19). | Purged by a job; see decision 9 |

A sync in progress is an **activity**, not a status. Each connection DTO carries `activity: null | { kind, daysDone, daysTotal }` from its open `SyncRun`. That powers the backfill progress on PG12 and PG32 (IC27).

Connector failures map to states in one place:

- `AUTH_EXPIRED` → `EXPIRED`
- `PERMISSION` or `ACCOUNT_CLOSED` → `ERROR`
- `RATE_LIMITED` and `TRANSIENT` → retry with backoff, no status change (`DELAYED` appears on its own after 6 hours)

BR35's lapsed subscription will later pause syncing with `statusReason = SUBSCRIPTION_LAPSED`. Only the hook is reserved here.

## 3. Permissions and enforcement

These use the existing `can()` map. Every route sits under `/api/workspaces/:slug/**` behind `WorkspaceGuard`, so a foreign or unknown slug gets the same 404 (BR01). Connection ids from another workspace also get 404, because every tenant repo takes `workspaceId` as a required argument.

| Action | Owner | Admin | Editor | Viewer | Rule |
| --- | --- | --- | --- | --- | --- |
| List and read connections, imports, campaigns, spend | ✓ | ✓ | ✓ | ✓ | `workspace.read` |
| Start consent, connect, import a CSV | ✓ | ✓ | ✓ | — | `connection.create` (BR25) |
| Request a re-sync | ✓ | ✓ | ✓ | — | `connection.resync` (PG32) |
| Pause, resume, disconnect, set the conversion source | ✓ | ✓ | — | — | `connection.manage` (BR25) |
| Reconnect an Expired or Error connection | ✓ | ✓ | its creator only | — | **new** `connection.reconnect`, with a context check `{ isCreator }`, the same mechanism as the Admin limit |

The consent attempt belongs to the user who started it. Any other caller, even a member of the same workspace, gets 404 for that attempt's id. This is how the IC37 `state` is bound to the session: the callback is a top-level browser navigation and carries no bearer token, so the binding is checked on the next authenticated call.

## 4. Provider-neutral connector port

`src/modules/connections/connector.port.ts` declares it, and a `CONNECTORS` multi-provider token registers the implementations. `GET /connection-providers` reads the registry, so adding a connector later needs no endpoint change.

```ts
interface Connector {
    provider: Provider;
    kind: ConnectionKind;
    channel: Channel | null;
    consent: 'OAUTH' | 'NONE'; // CSV uses NONE
    requiredScopes: readonly string[];
    supportsPkce: boolean;
    maxBackfillDays: number;
    authorizeUrl(i: { state: string; redirectUri: string; codeChallenge?: string }): URL;
    exchangeCode(i: { code: string; redirectUri: string; codeVerifier?: string }): Promise<Grant>; // { secret, grantedScopes, expiresAt }
    refresh?(grant: Grant): Promise<Grant>;
    listAccounts(grant: Grant): Promise<ProviderAccount[]>; // externalId, name, currency, timezone
    structure(grant: Grant, accountId: string): AsyncIterable<CampaignNode>;
    spend(grant: Grant, accountId: string, range: DateRange): AsyncIterable<SpendRow>;
}
```

A connector throws only `ConnectorError { code, retryAfter? }`, using the codes in §2. Credentials pass through `CredentialVault` (`seal` and `open`, AES-256-GCM through `node:crypto` with `CREDENTIALS_KEY` and `keyId`), so a connector never touches the database.

**`SANDBOX`** serves its own consent page at `GET /api/oauth/sandbox/authorize`. That page offers Allow, Deny and Allow-without-reporting (to test partial consent) and redirects to the real callback. It returns three fixed accounts, one of which is already connected in the seed workspace, and it generates deterministic spend. Test hooks can force `AUTH_EXPIRED`, `PERMISSION` and `RATE_LIMITED`. It is registered only when `CONNECTORS_SANDBOX=true`, and boot refuses that flag in production.

## 5. Consent round trip (IC37, PG12, F02, F19)

This follows Phase 7 decision 5: the backend owns start and callback and holds the tokens, and the frontend receives the outcome as a query parameter on PG12.

1. **Start.** `POST /workspaces/:slug/connections/authorisations { provider, backfillDays, returnPath, connectionId? }`.
   - Gate: `connection.create`. With a `connectionId` (a reconnect), the gate is `connection.reconnect`.
   - `returnPath` must match the PG12 route for this slug; anything else gets 422, which closes an open redirect.
   - It generates `state` (32 random bytes, the `newToken` helper) and a PKCE verifier, and caches the attempt.
   - It returns `{ authorisationId, url, expiresAt }`.
2. **Callback.** `GET /oauth/:provider/callback?code&state` (or `&error`) is public.
   - It consumes the attempt by the state hash. A mismatched, reused or expired state goes to outcome `expired`.
   - It exchanges the code and compares the granted scopes exactly with the required set.
   - It stores the sealed grant in the attempt, writes nothing to the database and redirects 303 to `FRONTEND_URL + returnPath?authorisation=<id>&outcome=granted|cancelled|denied_scopes|failed|expired`.
   - Because the redirect target is a Tidemark page, the popup's `postMessage` to its opener comes from Tidemark's own origin (IC37). The frontend handles that.
3. **Read the outcome.** `GET …/authorisations/:id` returns `{ provider, outcome, missingScopes[], expiresAt }`. `missingScopes` comes with plain-language reasons from a constants file.
4. **Choose accounts.** `GET …/authorisations/:id/accounts` returns the provider's accounts with `alreadyConnected` (this workspace only; other workspaces are never revealed).
5. **Connect.** `POST …/connections { authorisationId, accountIds[], backfillDays }`.
   - In one transaction it creates the `ProviderCredential`, a `CONNECTING` `Connection` per account and an `AuditEvent(connection.added)` per account.
   - It then queues a `BACKFILL` run for each connection, and the connection moves to `BACKFILLING`.
   - An account already connected here gets 409, with the existing connection's id.
   - `backfillDays` is capped at the lower of `HISTORY_WINDOW` (730 days) and the connector's `maxBackfillDays`.
   - The attempt is consumed.
6. **Reconnect.** `POST …/connections/:id/reconnect { authorisationId }`.
   - It swaps in the new credential, keeps history and queues a `BACKFILL` run for the gap since `lastSucceededAt`. It is audited as `connection.reconnected`.
   - If the new login can't see that `externalAccountId`, it gets 409 "This login can't see that account".

## 6. Syncs, backfill and CSV import

- **Backfill** works backwards from yesterday in 30-day windows. `daysDone` advances after each window commits, so progress is real and an interrupted run resumes.
- **Scheduled sync** runs hourly per `HEALTHY` connection (A16 assumes at least hourly). It re-pulls the last 7 account days each time, because platforms restate (A19). Rows inside that window are marked `provisional`.
- **Re-sync** is `POST …/connections/:id/sync`. If a run is already open, it returns 202 with that run, so the request is idempotent. It is also throttled per connection (decision 11).
- **Ingest is idempotent.** It upserts on (`connectionId`, `externalId`) for the hierarchy and on (`adId`, `date`) for spend, so re-running a window or re-uploading a file never double-counts.
- **CSV import** is `POST …/connections/:id/spend-imports` (the file is the request body as `text/csv`, `?dryRun=true` to validate only). It is allowed only on `CSV` connections, so a file can never fight a platform sync over the same rows.
  - **Columns:** `date` (YYYY-MM-DD), `campaign_id`, `campaign_name`, `ad_group_id`, `ad_group_name`, `ad_id`, `ad_name`, `spend`, `impressions`, `clicks`.
  - **IDs are optional.** A missing id becomes a stable key derived from the normalised name.
  - **`spend` is a decimal string in major units.** It is parsed to minor units by the currency's exponent with no floats (GBP 2, JPY 0, KWD 3). Negative values, exponents and thousands separators are refused.
  - **Currency:** one currency per file, the connection's.
  - **Limits:** 10 MB and 100,000 rows (decision 7).
  - **Errors:** the whole file is refused with 422 and an `errors` list by line and column. Nothing partial is written.
  - **Re-uploads:** the file's SHA-256 is recorded, and the same file re-uploaded reports "already imported" with the earlier result.
- **Manual freshness.** A `CSV` connection is `HEALTHY` while its last import succeeded. Its freshness (BR28) is the import time, and it is never `DELAYED` (decision 8).
- **Purge** deletes a `DISCONNECTED` connection's hierarchy, spend, imports and credential once `purgeAfter` passes, and revokes the grant at the provider if `revoke` exists.

## 7. Audit events (BR23)

Add these to `AUDIT_ACTIONS`. No migration is needed, because actions are checked in code. Each event records `before` and `after` status.

| Action | Written by |
| --- | --- |
| `connection.added` | connect (one per account) |
| `connection.paused`, `connection.resumed` | PATCH |
| `connection.reconnected` | reconnect |
| `connection.removed` | DELETE |
| `connection.resync_requested` | POST sync (PG32 says all actions are audited) |
| `conversion_source.changed` | PUT conversion source, and the automatic first choice (decision 10) |
| `spend.imported` | a committed CSV import, with row counts |

New targets: `connection` and `spend_import`. State changes the system makes (Expired, Error) are not audit events. They feed notifications (F15, S7).

## 8. Endpoints

All of these are under `/api`, carry `@ApiEnvelope(Dto)` and use kebab-case. `…` stands for `/workspaces/:slug`.

| Endpoint | Gate | Frontend |
| --- | --- | --- |
| `GET /connection-providers` (kind, channel, consent type, scopes with reasons, max backfill) | signed in | PG12 |
| `POST …/connections/authorisations` | `connection.create`, or `connection.reconnect` with a `connectionId` | PG12 (IC37 start) |
| `GET /oauth/:provider/callback` | public; the state hash | provider redirect → PG12 |
| `GET /oauth/sandbox/authorize` | public; sandbox only | the sandbox consent page |
| `GET …/connections/authorisations/:id`, `GET …/authorisations/:id/accounts` | the attempt's user | PG12 |
| `POST …/connections { authorisationId, accountIds }`, `POST …/connections/manual { kind, channel?, name, currency, timezone }` | `connection.create` | PG12 |
| `GET …/connections` (with `effectiveStatus`, `activity`, `isConversionSource`, creator, `lastSucceededAt`) | member | PG32 |
| `GET …/connections/:id` (polled for backfill progress) | member | PG12, PG32 |
| `PATCH …/connections/:id { paused }` | `connection.manage` | PG32 |
| `DELETE …/connections/:id` → `DISCONNECTED` | `connection.manage` | PG32 (IC20) |
| `POST …/connections/:id/sync` (202) | `connection.resync` | PG32 |
| `POST …/connections/:id/reconnect` | `connection.reconnect` | PG12 (F19) |
| `PATCH …/conversion-source { connectionId \| null }` (PATCH, because the CORS allow-list has no PUT) | `connection.manage` | PG32 (BR06) |
| `POST …/connections/:id/spend-imports?filename=&dryRun=` (body is the file as `text/csv`, so no multipart dependency), `GET …/connections/:id/spend-imports` | `connection.create` / member | PG32 |
| `GET /workspaces/health` (one batched call for all my memberships: connections not Healthy, last data time; pacing and alert counts are null until S5) | signed in; own memberships only | PG13 (H3) |
| `GET …/campaigns?from&to` (with spend totals), `GET …/campaigns/:id` (ad groups and ads with spend), `GET …/spend?from&to&campaignId` (daily series) | member | S4 (PG14, PG16, PG17); these are here so domain.md phase 2's done-when can be tested |

`GET /workspaces/:slug` gains `deduplication: boolean`: true when the conversion source is set and its effective status is not Disconnected. PG12 and PG14 use it for the BR06 notice.

**Environment:**

- `CREDENTIALS_KEY` (32 bytes, base64) and `CREDENTIALS_KEY_ID`
- `FRONTEND_URL` (the callback redirect)
- `API_PUBLIC_URL` (the provider `redirect_uri`)
- `CONNECTORS_SANDBOX`

All four go into `.env.example`.

## 9. Tests (definition of done)

- **Unit:**
  - the state transitions in §2, table-driven;
  - `effectiveStatus()` at the 6-hour boundary;
  - the `ConnectorError` → status map;
  - exact scope comparison;
  - `can()` for `connection.reconnect` (the creator Editor passes, any other Editor fails);
  - the CSV parser: minor units per currency exponent; it refuses floats, exponents, negatives, bad dates and mixed currencies;
  - `CredentialVault` round trip, and refusal of a tampered tag.
- **Integration (Testcontainers):**
  - a second live connection for the same account fails on the partial index;
  - a second open `SyncRun` fails;
  - re-importing the same rows leaves the totals unchanged;
  - purge removes a connection's data after `purgeAfter`;
  - the stored `secret` never contains the plaintext token.
- **E2E (in-memory, `SANDBOX`):**
  - start → callback → accounts → connect → `BACKFILLING` with progress → `HEALTHY`;
  - cancel and partial consent create nothing;
  - a reused or expired state gives outcome `expired`;
  - another member gets 404 on someone else's authorisation;
  - a foreign workspace gets 404;
  - a Viewer gets 403 on connect, and an Editor gets 403 on pause and disconnect;
  - a forced `AUTH_EXPIRED` → `EXPIRED` → the creator Editor reconnects and history is kept;
  - disconnect → `DISCONNECTED` with an audit row;
  - a CSV import on a manual connection → `GET …/campaigns` shows spend by campaign for a month (domain.md phase 2's done-when);
  - no response anywhere contains a credential field.

## 10. Decisions for the owner

1. **First ad platforms (S3 ships with sandbox and CSV only).** The candidates are Google Ads, Meta, TikTok, LinkedIn and Microsoft Ads. Proposed: Google Ads and Meta first, on the guess that most of the personas' paid spend is there (unverified; worth checking with the first customers). Each gets a stackcraft pick (official SDK or plain REST over native `fetch`) before install. Start the platforms' developer access reviews early, because Google Ads needs an approved developer token and Meta needs App Review, and both can take weeks (unverified, check current terms).
2. **First commerce sources (the conversion source, BR06).** The candidates are Shopify, Stripe and WooCommerce, plus the built-in sales ingest API and CSV from the sales plan. Proposed: built-in ingest and CSV in S4, with Shopify as the first connector; each is a stackcraft pick.
3. **The sandbox connector** in development and test, refused in production (proposed).
4. **One `Connection` model for both kinds**, replacing domain.md's `AdAccount` (proposed).
5. **Credential encryption:** application-level AES-256-GCM with an environment key and `keyId` rotation, no new dependency (proposed), or a managed KMS (a stackcraft pick, paid).
6. **Job runner** for backfill, hourly sync and purge. This blocks the build: a stackcraft pick between a Redis-backed queue on the existing Redis and a Postgres-backed queue, to be made before S3 code starts.
7. **CSV format and limits** as in §6: 10 MB, 100,000 rows, one currency per file, all-or-nothing. Proposed parser: a small strict built-in parser, no dependency; otherwise a stackcraft pick.
8. **Manual connections never go `DELAYED`.** Freshness shows the import time (proposed).
9. **A Disconnected connection within 30 days:** reconnecting the same account restores it with its history (proposed), or a removal is final for the account.
10. **Conversion source default:** the first sale source connected becomes the conversion source automatically when none is set, audited (proposed). Changing it after that stays with Owner and Admin (BR25).
11. **Re-sync throttle:** one open run per connection, and at most one request per 15 minutes (proposed).
12. **Backfill choices for IC12:** 90 days, 1 year and 2 years, capped by the provider (proposed).
13. **Confirm `OAUTH_ATTEMPT_TIMEOUT` = 10 minutes.** Phase 7 lists it as an assumption.
14. **Reporting day:** spend keeps the ad account's own day (platforms report per account day). When the account's time zone differs from the workspace's, S4 shows a note rather than re-bucketing (proposed).

Approved on 2026-12-03 with every proposed answer: decisions 1 to 4 and 7 to 14 as proposed, and these owner decisions recorded:

5. **Credential encryption** is application-level AES-256-GCM through `node:crypto`, with an environment key and `keyId` rotation. No KMS for now.
6. **Job runner: pg-boss 12** (picked 2026-12-03 from a stackcraft comparison). It wins because a job can be added inside the same Prisma transaction that writes the connection (`fromPrisma(tx)`, which needs Prisma 7 with `@prisma/adapter-pg`, our setup). A rolled-back connect therefore never leaves a stray backfill job, and no Redis is needed. Usage:
    - an `exclusive` policy keyed on `connectionId` (one open job per connection);
    - cron schedules for the hourly sync and the daily purge;
    - for Retry-After, the job finishes and a new one is sent with `startAfter`, under the `stately` policy.

    Ranked below it:
    - BullMQ 6 with `@nestjs/bullmq`: best Retry-After handling, but no transactional enqueue (we would need an outbox), and its Redis needs `noeviction`, which conflicts with sharing the cache Redis;
    - Graphile Worker 0.18: pre-1.0, and its dedup can't enforce one open job;
    - no library: we would own leases, recovery and backoff;
    - hosted Inngest (from $99/mo) or Trigger.dev ($50/mo plus usage): no transactional enqueue, and Trigger.dev runs outside the API.

    **Risks:**
    - [Prisma #27901](https://github.com/prisma/prisma/issues/27901) (unconfirmed) reports transaction rollbacks under load with driver adapters and pg-boss workers. Watch it; the rollback integration test guards the behaviour.
    - pg-boss has no official Nest module.
    - It needs Node 22.12 or later.

    Sources: [npm](https://www.npmjs.com/package/pg-boss), [adapters](https://pgboss.io/api/adapters), [queue policies](https://pgboss.io/api/queues), [jobs](https://pgboss.io/api/jobs), [BullMQ production](https://docs.bullmq.io/guide/going-to-production).

**Build notes, job runner (2026-12-04):** pg-boss 12.40.1 sits behind `SYNC_QUEUE`, `ATTRIBUTION_QUEUE` and `FX_QUEUE`. A global `JobRunner` loads it with a dynamic `import()` and starts it on bootstrap when `JOB_RUNNER=pgboss`, the default outside tests. Tests use the in-process queues (`JOB_RUNNER=inprocess`).

| Queue | Policy | Key | Trigger |
|---|---|---|---|
| `sync.run` | `exclusive` | `connectionId` | Sent inside the transaction that opens the run (`fromPrisma(tx)`, through the repo's `RunEnqueuer` hook) |
| `sync.deferred` | `stately` | `connectionId` | Retry-After: the rate-limited run fails and a fresh run is sent with `startAfter` |
| `sync.hourly` | `stately` | — | Cron `0 * * * *` UTC; opens a `SCHEDULED` catch-up run per `HEALTHY` connection whose provider pulls spend |
| `connections.purge` | `stately` | — | Cron `15 3 * * *` UTC; deletes `DISCONNECTED` connections past `purgeAfter` (cascading) and their orphaned credentials |
| `fx.refresh` | `stately` | — | Cron `30 16 * * *` Europe/Berlin |
| `attribution.sale` / `attribution.workspace` | `stately` | sale / workspace | Sent after the write commits; the handlers are idempotent |
| `attribution.customer` | `standard` | — | Each job carries its own window |

- **Retries:** 3, with a 60 s exponential backoff.
- **Shutdown:** `stop()` is graceful, with a 30 s timeout.
- **Purge audit:** none, because there is no system actor kind; the removal itself is audited when it happens.
- **Not yet verified:** the rollback integration test (Prisma #27901) waits for Docker.
