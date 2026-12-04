# Sales and Attribution — Tidemark API (S4, S5)

Status: **Approved 2026-12-03**. Decision 9 (currency rate source) approved 2026-12-04: Frankfurter. Being built behind the job port.

This covers [domain.md](domain.md) phases 3 and 4 (`Sale`, `Touchpoint`, API-key ingest, attribution, receipts). It sits on [connections-and-spend.md](connections-and-spend.md) (sale-source connections, the conversion source, the job port) and [workspace-roles.md](workspace-roles.md) (`WorkspaceGuard`, `can()`, `AuditService`). It is the backend for S4 (role-home summaries, campaign figures with credited revenue) and S5 (Sales, the sale journey, model comparison and reconciliation: PG21, PG22, PG23, F04, F07).

Rules cited as BRxx and Axx are in `../frontend/generated/design-os/phase-1-product-vision.md`, and PGxx in `phase-4-page-blueprints.md`.

**Still no third-party API.** Sales and touchpoints arrive through two built-in paths, so S4 and S5 work end to end without a commerce connector:

- a server-to-server **ingest API** with a workspace API key;
- **CSV import** on a manual sale-source connection, the same mechanism as spend files.

Shopify, the first commerce connector (S3 decision 2), later plugs into the same `Connector` port.

## 1. Model

Money is integer minor units plus an ISO 4217 code. Every row carries `workspaceId`.

| Model | Holds | Key fields and constraints |
| --- | --- | --- |
| `Sale` | An order from the business's own records | `connectionId` (a `SALE_SOURCE` connection), `externalId`, `occurredAt`, `amountMinor` BigInt, `currency`, `reference` (order number, masked for staff), `customerKey` (hashed, §4), `refundedMinor` BigInt default 0, `refundedAt`, `startedByCampaignId` and `closedByCampaignId` (BR07, set by the engine), `attributedAt`. Unique (`connectionId`, `externalId`). |
| `Touchpoint` | A paid click or visit before a sale | `externalId` (the sender's event id), `customerKey` (hashed), `occurredAt`, `clickIdKind` (`GCLID`, `FBCLID`, `TTCLID`, `MSCLKID`, `LI_FAT_ID`) and `clickId`, the five `utm_*` fields, `adId` and `campaignId` (nullable until matched), `matchedBy` (`CLICK_ID`, `UTM_ID`, `UTM_NAME`, `NONE`). Unique (`workspaceId`, `externalId`). |
| `SaleAttribution` | The computed answer: credit per touch per model | `saleId`, `model` (`AttributionModel`), `touchpointId`, `campaignId`, `adId`, `position` (`ONLY`, `FIRST`, `MIDDLE`, `LAST`), `creditMinor` BigInt. Credit always sums exactly to the sale's net amount (§3). |
| `CreditDaily` | A rollup that keeps reads under 2 s at p95 (R4) | `date` (workspace day), `campaignId`, `model`, `currency`, `creditedMinor`, `sales`; unique (`workspaceId`, `date`, `campaignId`, `model`, `currency`). The engine maintains it. |
| `IngestKey` | An API key for one sale source | `connectionId`, `prefix` (first 8 characters, shown in lists), `keyHash` (SHA-256), `createdById`, `lastUsedAt`, `revokedAt` |
| `SpendDaily` (S3) gains | Platform-claimed results, kept apart from credit (BR29) | `claimedConversions` Int, `claimedRevenueMinor` BigInt, both default 0 |
| `Workspace` gains | The attribution lookback (A24) | `lookbackDays` Int default 30 |
| `ConnectionProvider` gains | The built-in ingest source | `INGEST_API`, a `SALE_SOURCE` with no consent screen, fed by its keys |

All four models are computed for every sale and stored. Comparing models (F07) is then a read, and changing the workspace default (BR08) never triggers a recompute.

**A sale with no matched touch** inside the lookback has no `SaleAttribution` rows. It is reported as **unattributed** (PG22 empty state), never dropped.

## 2. De-duplication and the conversion source (BR05, BR06, BR29)

- **Credited revenue only counts sales from the workspace's conversion source** (`Workspace.conversionSourceId`, from S3). Each sale is counted once, whatever number of platforms claimed it.
- **Without a conversion source, de-duplication is off.**
  - Reads return `deduplication: false`.
  - Credited revenue is null, never a platform sum.
  - Platform-claimed figures are shown on their own, labelled as claims (BR06).
- **Sales from other sale sources** are kept and listed with their source, but they are not credited while another source is the conversion source.
  - So switching the source (Owner or Admin, BR25) is a read-time change: the next read reflects the new source, with no recompute.
- **Platform claims are never added to credit (BR29).** They live on `SpendDaily` (`claimedConversions`, `claimedRevenueMinor`):
  - from two optional CSV spend columns, `conversions` and `conversion_value`;
  - later from connectors.
  - Only reconciliation reads them.

## 3. The attribution engine

`src/modules/core/attribution/engine.ts` is a pure function with no I/O:

```ts
attribute(sale: { netMinor: bigint }, touches: MatchedTouch[], model: AttributionModel): Credit[]
```

**Which touches count:**

- touches matched to a campaign (`matchedBy` is not `NONE`);
- with the same `customerKey` as the sale;
- with `occurredAt` inside [`sale.occurredAt − lookbackDays`, `sale.occurredAt`];
- ordered by `occurredAt`, then `id`, so ties are stable.

Unmatched (organic or direct) visits never take credit (decision 3).

**Weights** are in basis points, out of 10,000:

| Model | 1 touch | 2 touches | 3 or more touches |
| --- | --- | --- | --- |
| `FIRST_TOUCH` | 100 % | first 100 % | first 100 % |
| `LAST_TOUCH` | 100 % | last 100 % | last 100 % |
| `LINEAR` | 100 % | 50 / 50 | equal shares |
| `POSITION_BASED` (default, BR07) | 100 % | 50 / 50 (decision 2) | first 40 %, last 40 %, the middle touches share 20 % equally |

**Exact sums.** Each touch gets `floor(netMinor × weight / 10000)`. Whatever minor units are left over go to the **starting touch** (BR07). Credit therefore sums exactly to the net amount, under every model and in every currency. A property test enforces this (§8).

**Started-by and closed-by** (BR07) are the first and last counted touches' campaigns. They are stored on the `Sale` under any model, so F04 can always answer them.

**Refunds (A25):**

- A refund updates `refundedMinor`.
- The engine credits the net amount (`amountMinor − refundedMinor`), and the change lands in the sale's own period.
- The sale stays listed, marked refunded.

**Recompute** runs as jobs behind the job port from S3 (`SyncQueue`, generalised to named jobs; pg-boss once installed):

- `attribution.sale`: one sale. Queued in the same transaction as the sale's insert or refund, with an `exclusive` policy keyed on `saleId`.
- `attribution.customer`: every sale of one `customerKey` from the touch's time to `touch.occurredAt + lookbackDays`. Queued when a touchpoint arrives late.
- `attribution.workspace`: chunked by month. Queued when `lookbackDays` changes or campaigns are re-matched (a CSV spend import adds campaigns that waiting UTM touches can now match).

Each job replaces one sale's `SaleAttribution` rows and adjusts `CreditDaily` in the same transaction, so a crash never leaves half a receipt.

## 4. Ingest

**Keys:**

- `POST …/connections/:id/ingest-keys` on an `INGEST_API` connection, Owner or Admin (`connection.manage`).
- The raw key (`tmk_` + 32 random bytes, base64url) is returned **once**; only its SHA-256 is stored.
- Keys are listed by prefix and revoked with DELETE. Both actions are audited.

**Endpoints:**

- `POST /api/ingest/sales` and `POST /api/ingest/touchpoints` take `Authorization: Bearer tmk_…`.
- An `IngestKeyGuard` resolves the key to its workspace and connection. A revoked or unknown key gets 401. A key can never write to another workspace, because the workspace comes from the key, never from the body.
- Batches are at most 1,000 items, rate-limited per key.
- The response is 202: `{ accepted, duplicates, rejected: [{ index, errors }] }`. Valid items are kept and invalid ones are reported by index (decision 7).

**Idempotency:**

- Upsert on (`connectionId`, `externalId`) for sales and (`workspaceId`, `externalId`) for touchpoints. Re-sending the same item changes nothing.
- An item with the same id but different values updates the row and re-queues attribution. That is how refunds and corrections arrive.

**Customer identifiers (A18):**

- Senders pass `customer: { email?, id? }`.
- The API normalises it (lowercase, trimmed email; otherwise the id) and stores only `HMAC-SHA256(CUSTOMER_KEY_SECRET, workspaceId + identifier)`. The raw value never reaches the database or the logs.
- Keying the HMAC per workspace means one shopper's key can't be joined across workspaces.

**Matching a touch to an ad** (first match wins):

1. Click id: needs per-click data from connectors, so it is reserved until they exist.
2. `utm_id` equal to a campaign `externalId` (`UTM_ID`).
3. `utm_campaign` equal to a campaign name (normalised), and `utm_content` equal to an ad name within it (`UTM_NAME`).

Unmatched touches are kept as `NONE` and re-matched when campaigns change.

**CSV** follows the S3 import mechanism: a `text/csv` body, all-or-nothing, a dry run, duplicate-file detection.

- `POST …/connections/:id/sales-imports` on a manual `SALE_SOURCE`. Columns: `order_id`, `occurred_at` (ISO 8601 with offset), `amount`, `currency`, `customer_email` or `customer_id`, optional `reference` and `refunded_amount`.
- `POST …/connections/:id/touchpoint-imports`. Columns: `event_id`, `occurred_at`, `customer_email` or `customer_id`, `utm_*`, `click_id`, `click_id_kind`.

## 5. Reads

All are under `WorkspaceGuard`, for members, with `?from&to` in the workspace's days (BR22) and `?model`, which defaults to the workspace default. Each response carries:

- `deduplication`;
- `freshness`: the last successful sync behind the figure, plus whether every connection feeding it is Healthy (BR28);
- `currency`.

**Currency (BR22, A13):** a daily `fx.refresh` job copies Frankfurter rates (against EUR) into `FxRate`: rate, observed date and provider. Conversion reads stored rows only and never calls the provider. It uses the newest rate on or before the amount's own date, crossed through EUR. Reports (models, reconciliation, overview, campaign credit) read daily rows, convert each at its own day's rate through `FxService.toReporting`, and then sum. `converted` is true only when every figure is in the workspace currency; a day with no rate within 7 days keeps its own currency row. Campaign credit converts into the campaign's own spend currency, so its return ratio compares like with like. The sales list and receipt show each sale in its own currency.

| Endpoint | Returns | Frontend |
| --- | --- | --- |
| `GET …/conversions?from&to&model&campaignId&cursor` | Sales, cursor-paginated: time, amount, source, refunded, started-by and closed-by campaigns, credited campaigns for the model, touch count | PG21 (labelled "Sales") |
| `GET …/conversions/:id?model` | The receipt: the sale, ordered touches (time, channel, campaign, ad, connection), credit per touch for the chosen and default models, started-by and closed-by, or `unattributed`. It replaces domain.md's `GET /receipts/:saleId`. | PG22, F04 |
| `GET …/attribution/models?from&to&by=channel\|campaign` | Credited revenue per channel or campaign for all four models side by side | PG23, F07 |
| `GET …/attribution/reconciliation?from&to` | Per platform: claimed revenue and conversions, credited revenue under the default model, and the over-claim (sum of claims − de-duplicated sales) | PG23, H4 |
| `GET …/campaigns?from&to&model` (S3 endpoint, extended) | Adds `creditedRevenueMinor` and `returnRatio` (credited ÷ spend, null when spend is 0) | PG16, PG17 (S4) |
| `GET …/overview?variant=MARKETER\|GROWTH_LEAD\|FINANCE\|EXECUTIVE&from&to&model` | Pre-aggregated role-home figures (PG14). Pacing and alert fields are null until S6 builds budgets and alerts. | PG14: H1, H2, H4, H5 |

**The overview variants:**

- **H1 (Marketer):** campaigns the member favourited or edits, with spend, credited revenue and return; the change since the previous day.
- **H2 (Growth lead):** spend, credited revenue and return per channel for the range and the prior period; connections not Healthy.
- **H4 (Finance):** spend against credited revenue per channel and per connection; claimed against credited revenue; a currency breakdown.
- **H5 (Executive):** total spend, credited revenue, return, and the change on the prior week.

Every variant reads `CreditDaily` and `SpendDaily` rollups only, so it never runs the engine during a request.

## 6. Permissions, tenancy and audit

- **Permissions:**
  - Reads are for members (`workspace.read`).
  - Ingest keys, and changing the conversion source, the default model or the lookback, need `connection.manage` or `workspace.settings` (Owner, Admin; BR08, BR25).
  - CSV imports need `connection.create` (Owner, Admin, Editor).
- **Tenancy:**
  - Every new repo method takes `workspaceId`.
  - The ingest guard gets the workspace from the key and passes it the same way.
  - An id from another workspace gets 404.
- **Staff (BR27):** platform staff reading a workspace see `reference` masked, as Phase 3 §5.5 requires.
- **Audit (BR23):** these new actions go in `AUDIT_ACTIONS`, with no migration needed:
  - `ingest_key.created` and `ingest_key.revoked`;
  - `sales.imported` and `touchpoints.imported`;
  - `workspace.settings_changed` already covers the default model and lookback (BR23 "default model changed").
- **Not audited:** sale and touchpoint ingest are high-volume data, not sensitive actions, so they are recorded on the import or key row instead.

## 7. Endpoints

All of these are under `/api`, carry `@ApiEnvelope(Dto)` and use kebab-case.

| Endpoint | Gate | Frontend |
| --- | --- | --- |
| `POST /ingest/sales`, `POST /ingest/touchpoints` | ingest key | server-to-server |
| `POST`/`GET`/`DELETE …/connections/:id/ingest-keys` | `connection.manage` | PG32 |
| `POST`/`GET …/connections/:id/sales-imports`, `…/touchpoint-imports` | `connection.create` / member | PG32 |
| `GET …/conversions`, `GET …/conversions/:id` | member | PG21, PG22 |
| `GET …/attribution/models`, `GET …/attribution/reconciliation` | member | PG23 |
| `GET …/campaigns` (now with `model`), `GET …/overview` | member | PG14, PG16, PG17 |
| `PATCH /workspaces/:slug` gains `lookbackDays` (1 to 90) | `workspace.settings` | PG23, PG33 |

**Environment:** `CUSTOMER_KEY_SECRET` (32 bytes, required in production).

## 8. Tests (definition of done)

- **Unit:**
  - The engine, table-driven: 1, 2, 3 and 5 touches under each model.
  - A **property test**: for random amounts (0 to 10⁹ minor units), touch counts (1 to 50) and currency exponents (0, 2, 3), credit sums exactly to the net amount and every leftover unit sits on the starting touch.
  - The lookback boundary, in and out by one millisecond.
  - Refunds net down credit.
  - The UTM matching order.
  - Customer-key hashing: same input gives the same key; a different workspace gives a different key; the raw value never appears.
- **Integration (Testcontainers):**
  - unique indexes on sales and touchpoints;
  - a job queued in the sale's transaction rolls back with it;
  - re-ingesting a batch leaves `CreditDaily` unchanged;
  - a late touch re-attributes earlier sales.
- **E2E (in-memory):**
  - The S5 exit: a CSV spend month plus ingested touches and sales → `GET …/conversions/:id` shows started-by and closed-by campaigns under every model, and credit sums to the sale with the leftover on the starting touch.
  - Reconciliation shows the over-claim.
  - Without a conversion source, credit is null and `deduplication: false`.
  - A revoked key gets 401, and another workspace's key can't write here.
  - A Viewer gets 403 on keys.
  - Staff see the order reference masked.
- **Performance:** `GET …/overview` and `GET …/campaigns` within 2 s at p95 on a dataset sized from SCALE_TARGET (R4). That needs the owner's go-ahead for a database.

## 9. Decisions for the owner

1. **Lookback window (A24):** 30 days by default, a workspace setting from 1 to 90 days (proposed).
2. **Position-based with exactly two touches:** 50 / 50 (proposed; the 20 % middle share has nowhere to go), or 40 / 40 with the remaining 20 % to the starting touch.
3. **Only touches matched to a campaign take credit.** Organic and direct visits are kept but never credited (proposed, "last non-direct").
4. **UTM convention for matching:** `utm_id` = campaign id first, then `utm_campaign` = campaign name with `utm_content` = ad name (proposed). Click-id matching waits for connectors.
5. **Customer identifiers (A18):** accept raw email or id and keep only a per-workspace HMAC with `CUSTOMER_KEY_SECRET` (proposed), or require senders to hash before sending. Legal review before launch either way.
6. **Refunds (A25):** credit the net amount in the sale's own period, and keep the sale listed as refunded (proposed, as A25 says).
7. **Ingest batches:** keep valid items and report invalid ones by index (proposed), or all-or-nothing like CSV. At most 1,000 items per batch, rate-limited per key.
8. **Who manages ingest keys:** Owner and Admin; the key is shown once and starts `tmk_` (proposed).
9. **Currency rate source (A13).** This blocks converted figures for multi-currency workspaces. It is a stackcraft pick due before S4's exit (Phase 8 lists it under "Decisions before S4"). Until then, figures are returned per currency and marked unconverted (proposed).
10. **Platform claims:** stored per ad per day on `SpendDaily` from two optional CSV columns now, and from connectors later (proposed). PG22's per-sale "platforms that claimed it" waits for connectors, because platforms report claims per campaign and day, not per order.
11. **The `CreditDaily` rollup** maintained by the engine, to meet 2 s at p95 (proposed), or aggregate on the fly and measure first.
12. **No browser tag in this plan.** Touchpoints arrive by server-side ingest and CSV only (proposed). A first-party tag or pixel is its own plan and stackcraft pick.
13. **Retention:** sales, touchpoints and attributions keep `HISTORY_WINDOW` (2 years), with older rows purged by a monthly job (proposed). The legal review may shorten it for touchpoints.
14. **Receipts** are served by `GET …/conversions/:id`, replacing domain.md's `GET /receipts/:saleId`; one endpoint, labelled "Sales" everywhere (proposed).

Approved on 2026-12-03 with every proposed answer: decisions 1 to 8 and 10 to 14 as proposed. Decision 9 (currency rate source) is out for a stackcraft comparison; until it lands, figures stay per currency and are marked unconverted.

**Risks:**

- **Customer identifiers (A18).** The HMAC handling in decision 5 still needs a legal review before launch. That review may also shorten touchpoint retention (decision 13).
- **The job runner.** Recompute jobs depend on pg-boss, and with it on the S3 plan's risk note about [Prisma #27901](https://github.com/prisma/prisma/issues/27901).

**Build notes (2026-12-04):**

- **Lookback setting.** It is set by `PATCH /workspaces/:slug/attribution/settings` (`workspace.settings`), not `PATCH /workspaces/:slug`. The reason: changing it queues a workspace-wide recompute, and the workspaces module can't reach the attribution queue without a module cycle.
- **CSV imports of sales and touchpoints** are all or nothing and idempotent by external id. They keep no file record. Spend imports, by contrast, keep a SHA-256 file record.
- **Env.** `.env.example` gains `CUSTOMER_KEY_SECRET` (at least 32 characters; required in production; development falls back to a fixed secret).
- **Jobs run in process** behind `ATTRIBUTION_QUEUE` until pg-boss is installed. Like the sync queue, this is not durable across restarts.
- **The migration** `20261203150000_sales_and_attribution` is written and not applied.

**Decision 9, approved 2026-12-04: Frankfurter** ([frankfurter.dev](https://frankfurter.dev/), [docs](https://frankfurter.dev/docs/)). It was ranked ahead of ECB direct, Open Exchange Rates, Fixer and XE.

- **Why it won.** No key and no quota (rate-limited only against abuse). It blends reference rates from central banks, the ECB among them. History is daily. It is open source and can be self-hosted with Docker ([deploy](https://frankfurter.dev/deploy/)), which removes the single-vendor risk. Commercial use is free; per-provider endpoints carry their providers' terms.
- **API used.** v2 is `GET https://api.frankfurter.dev/v2/rates?base=EUR&from=…&to=…`. It returns `[{date, base, quote, rate}]` and a 422 for unknown currencies, as checked on 2026-12-04. v1 is deprecated but stays available.
- **Job.** It is called through native `fetch` with a 30 s timeout and no SDK. Each run resumes from the last stored day, in 92-day chunks; the first run backfills `HISTORY_WINDOW` (730 days). Rows whose quote is not an ISO 4217 code (the API also returns crypto) are dropped. Each run is idempotent through the unique key (provider, base, quote, observedOn). It runs daily at 16:30 Europe/Berlin, after the ECB publishes.
- **Risks.** It is a community-run free service with no SLA. A failed run is retried by the job runner, and reads fall back to the newest earlier rate and expose its `observedOn`. If the service goes away, self-host the same image. The license type is not stated on the site (unverified).
- **Lists (IC28, IC29, 2026-12-04).** `GET …/campaigns` returns `{ items, total, nextCursor, totals }`; it takes `sort`, `dir`, `limit` and `cursor`, with an offset cursor over the sorted set. `GET …/conversions` adds `sort` (`occurredAt`, `amountMinor`) and `dir`, with keyset cursors tied to the sort, plus `total` and `totals`. Totals cover the whole filtered set in the workspace currency, with `converted` and an `unconverted` list. Every list breaks ties on id.
- **`dataFrom` (IC08).** Each connection and the workspace detail carry the earliest day with spend or sales.
