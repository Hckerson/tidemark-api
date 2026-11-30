# Domain Plan — Tidemark API

Status: **draft, awaiting approval** (2026-11-30). Nothing below is built.

## What the API must answer

From the truth sheet (`../frontend/docs/STAGE_BRIEF.md`):

1. **Which ad spend led to this sale?** A sale runs backward through the touchpoints that preceded it to the ads, and the spend, that earned it (the "receipt").
2. **Is the budget on pace?** Spend to date against the budget for the period, with a warning when it burns too fast or too slow.
3. **The moment of action is connecting the first ad account**, so ad accounts and their spend are the first data in.

## Model

Money is integer minor units plus an ISO 4217 currency; never floats. Every row below carries `workspaceId` (tenant scope) except `Workspace` itself.

| Model | Holds | Key fields |
| --- | --- | --- |
| `Workspace` | A team's account; the tenant | name, currency, timezone |
| `Membership` | A user in a workspace | userId, workspaceId, role (`OWNER`, `MEMBER`) |
| `AdAccount` | A connected ad platform account | platform (`META`, `GOOGLE`, `TIKTOK`, `LINKEDIN`), externalId, currency, status (`CONNECTED`, `ERROR`, `DISCONNECTED`), encrypted credentials |
| `Campaign` → `AdGroup` → `Ad` | The platform hierarchy (Meta ad set and Google ad group both map to `AdGroup`) | externalId, name, status |
| `SpendDaily` | One row per ad per day: the fact table | adId, date, spendMinor, impressions, clicks; unique (adId, date) |
| `Sale` | An order from a commerce source | source (`SHOPIFY`, `STRIPE`, `API`), externalId, amountMinor, currency, occurredAt, customerKey (hashed) |
| `Touchpoint` | A click or visit tied to an ad | customerKey, adId (nullable until matched), clickId (gclid, fbclid), utm fields, occurredAt |
| `SaleAttribution` | The computed answer to question 1 | saleId, adId, model, weight (0..1), creditMinor |
| `Budget` | A planned spend | scope (workspace or campaign), period (month), amountMinor |
| `PaceAlert` | A raised warning | budgetId, state (`UNDER`, `OVER`), raisedAt, resolvedAt |

## Endpoints (all under `/api`, `@ApiEnvelope` on every response so the contract is typed)

| Module | Endpoints |
| --- | --- |
| `workspaces` | create, list mine, get, invite member, remove member |
| `ad-accounts` | list, connect (start), disconnect, sync now |
| `campaigns` | list with spend totals for a period; ads within a campaign |
| `spend` | daily series by workspace, campaign or ad for a period; CSV import |
| `sales` | ingest (API key), list for a period |
| `touchpoints` | ingest (API key, batch) |
| `receipts` | `GET /receipts/:saleId`: the sale, its touchpoints in order, the attributed ads with credit and the spend behind them |
| `budgets` | CRUD; `GET /budgets/:id/pace`: spent, expected-to-date, projected end, state |
| `alerts` | list open pace alerts, resolve |

## Rules the engine follows

- **Attribution default: last non-direct click within a 7-day click window.** It is explainable on one receipt, which is what the product shows. Linear is computed alongside for comparison. Data-driven models wait until there is volume to fit them.
- **Pace:** expected-to-date is the budget times the share of the period elapsed in the workspace's timezone (reuses `src/lib/period.ts`). `OVER` above 110 % of expected, `UNDER` below 90 %; both thresholds live in one constants file.
- **Ingest is idempotent:** unique on (source, externalId) for sales, (adId, date) for spend; re-sending upserts.
- **Recompute is a queued job** (Redis is already in the stack): a new sale or touchpoint batch enqueues attribution for the affected customer keys; a spend sync enqueues pace for the affected budgets.

## Phases

| Phase | Builds | Done when |
| --- | --- | --- |
| 1 | `Workspace`, `Membership`, workspace scoping guard | every query is tenant-scoped; e2e proves a user cannot read another workspace |
| 2 | `AdAccount`, campaign hierarchy, `SpendDaily`, CSV spend import | a workspace sees spend by campaign for a month from an imported file |
| 3 | `Sale`, `Touchpoint`, API-key ingest | sales and touchpoints arrive idempotently |
| 4 | Attribution job, `SaleAttribution`, `receipts` endpoint | a sale's receipt lists the ads and credit that sum to its amount |
| 5 | `Budget`, pace endpoint, `PaceAlert` job | a budget burning 20 % ahead raises `OVER` |
| 6 | Platform and commerce connectors | spend and sales sync without a CSV |

Phases 1–5 need no third-party API: CSV and ingest endpoints feed them, so the product works end to end before any connector exists.

## Decisions for the owner

1. **First connectors (phase 6):** which ad platforms and which commerce sources first. Each gets a stackcraft pick (official SDK vs REST client) before install.
2. **Attribution default:** last non-direct click (proposed) or another model.
3. **Pace thresholds:** 90 % / 110 % (proposed).
