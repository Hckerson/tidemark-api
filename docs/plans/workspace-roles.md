# Workspace and Role Model — Tidemark API (S2)

Status: **Approved 2026-12-02**. Built in S2; migration `20261202130000_workspaces_and_audit` is written and not yet applied.

Extends [domain.md](domain.md) phase 1 (`Workspace`, `Membership`, the workspace scoping guard). It replaces that plan's two roles (`OWNER`, `MEMBER`) with the four fixed workspace roles of BR02 and adds invitations (BR14), ownership transfer (BR03), slug rules (BR18, BR19) and the audit events those actions owe (BR23). Rules cited as BRxx live in `../frontend/generated/design-os/phase-1-product-vision.md`; the permission matrix is its Section 12, tightened by Phase 3 §5.3.

## 1. Model

| Model | Holds | Key fields and constraints |
| --- | --- | --- |
| `Workspace` | The tenant | `id` uuid, `name`, `slug` unique (lowercase, `[a-z0-9-]`, 3–48, not in `RESERVED_WORKSPACE_SLUGS`), `currency` ISO 4217 default `GBP`, `timezone` IANA, `paceTolerancePct` default 10, `defaultModel`, `ownerId` → User, `deletedAt` nullable |
| `WorkspaceSlugAlias` | A former slug, kept for the 90-day redirect (BR19) | `workspaceId`, `slug` unique, `expiresAt` |
| `Membership` | A user in a workspace | `workspaceId`, `userId`, `role` (`OWNER`, `ADMIN`, `EDITOR`, `VIEWER`), `homeView` (`MARKETER`, `GROWTH_LEAD`, `FINANCE`, `EXECUTIVE`, `WORKSPACE_ADMIN`) nullable = role default, `createdAt`; unique (`workspaceId`, `userId`) |
| `Invitation` | A pending seat | `workspaceId`, `email` (lowercased), `role` (never `OWNER`), `tokenHash` unique (SHA-256 of a 32-byte random token; the raw token is only in the email), `invitedById`, `expiresAt` (+7 days), `acceptedAt`, `revokedAt`; one open invitation per (`workspaceId`, `email`) |
| `OwnershipTransfer` | A pending hand-over | `workspaceId` unique while open, `fromUserId`, `toUserId` (must be a member), `createdAt`, `acceptedAt`, `cancelledAt` |
| `AuditEvent` | BR23 trail | `workspaceId`, `actorId`, `actorKind` (`MEMBER`, `SUPPORT`, `PLATFORM_ADMIN`), `action` enum, `targetType`, `targetId`, `before` json, `after` json, `reason` nullable (required for platform staff, BR27), `at` |

**One Owner (BR03).** `Workspace.ownerId` is the single source of truth, and the `OWNER` membership row mirrors it. A partial unique index (`CREATE UNIQUE INDEX … ON "Membership"("workspaceId") WHERE role = 'OWNER'`, raw SQL in the migration because Prisma has no partial-index syntax) makes a second Owner impossible at the database level.

**Platform roles (BR04, RG08).** `UserRole` gains `SUPPORT` next to `ADMIN` and `USER`. Support itself is S8 work. It is listed here so the enum migration happens once, and it appears in this design only where it affects guards.

**Deletion (BR19).** Soft-delete through `deletedAt`, purged by a job after 30 days. Every tenant query filters `deletedAt: null`.

## 2. Permissions

One pure map in `src/modules/workspaces/permissions.ts`, `can(role, action, ctx?)`, mirrored by the frontend's `lib/workspace/permissions.ts` (whose only job is deciding what to offer). The backend is the authority.

| Action | Owner | Admin | Editor | Viewer |
| --- | --- | --- | --- | --- |
| `workspace.read`, `export`, `comment`, `view.personal` | ✓ | ✓ | ✓ | ✓ |
| `plan.edit` (budgets, targets, alert rules, reports, schedules, shared views; BR26) | ✓ | ✓ | ✓ | — |
| `connection.create`, `connection.resync` | ✓ | ✓ | ✓ | — |
| `connection.manage` (pause, remove, conversion source; BR25) | ✓ | ✓ | — | — |
| `workspace.settings` (currency, time zone, default model, tolerance, integrations) | ✓ | ✓ | — | — |
| `member.invite`, `member.remove`, `member.role` | ✓ | Editors and Viewers only | — | — |
| `snapshot.manage`, `audit.read` | ✓ | ✓ | — | — |
| `billing` (BR24), `ownership.transfer`, `workspace.delete` | ✓ | — | — | — |

The Admin limit from Phase 3 §5.3 is the `ctx` argument. For `member.*`, an Admin is refused when either the target's current role or the requested role is `ADMIN` or `OWNER`, and an Admin may only invite as Editor or Viewer.

## 3. Enforcement

- **`WorkspaceGuard`.** Applied to every `/api/workspaces/:slug/**` route. It resolves the slug (or a live alias), loads the caller's membership and attaches `{ workspace, membership }` to the request. A non-member, an unknown slug and a deleted workspace all get the same **404**, so a slug's existence is never revealed (BR01). An alias hit gets **308** to the current slug.
- **`@Can('plan.edit')`.** A decorator read by the guard. A member without the permission gets **403** with a refusal message drawn from a constants file (the same pattern as `OWN_PROFILE_ONLY` in `src/common/enums/auth.ts`).
- **Tenant scoping.** Repos for tenant models take `workspaceId` as a required argument, so an unscoped query fails to compile rather than leaking. ESLint `no-restricted-imports` keeps services from reaching Prisma directly (same mechanism as production-readiness D4).
- **Platform staff.** `ADMIN` (and later `SUPPORT`) pass `WorkspaceGuard` only on `/api/admin/workspaces/:slug/**`. That route requires a `reason`, writes an `AuditEvent` and is read-only for Support (BR27). Staff never get a hidden membership.
- **RG05 precedent.** `GET /api/users/:id` is now self-or-ADMIN (done in S1). Member profiles inside a workspace (PG39) are served by `GET /api/workspaces/:slug/members/:userId` under `WorkspaceGuard`, not by the users endpoint.

## 4. Invitations (BR14, F13)

1. `POST /workspaces/:slug/invitations` `{ email, role }`, gated by `member.invite` plus the Admin limit. If an open invitation exists for that email, the token is replaced and the expiry reset, so there's always one live link. An address that already belongs to a member gets 409.
2. The email carries `/invite/{token}`. The API stores only `tokenHash`.
3. `GET /invitations/:token` (public) returns the workspace name, role and invited email. Expired, revoked or used tokens return one shared 410 response, so the API never says which.
4. `POST /invitations/:token/accept` (signed in) is refused with 403 `INVITE_EMAIL_MISMATCH` when the session email differs from the invited one; the frontend then offers to sign out and continue. Otherwise, in one transaction: create the `Membership`, set `acceptedAt`, write `AuditEvent(invitation.accepted)`. Single use is enforced by `UPDATE … WHERE acceptedAt IS NULL AND revokedAt IS NULL AND expiresAt > now()` returning one row, which also settles two concurrent accepts.
5. `DELETE /workspaces/:slug/invitations/:id` revokes. Sending and revoking are both audited (BR23).

## 5. Ownership transfer (BR03)

`POST /workspaces/:slug/ownership-transfer { toUserId }` (Owner only) opens a transfer. The receiving member accepts through `POST …/ownership-transfer/accept`, and in one transaction the old Owner becomes `ADMIN`, the receiver becomes `OWNER`, `Workspace.ownerId` moves and an audit event is written. The Owner can cancel the transfer while it is open. The account-deletion endpoint (RG06, S7) refuses while the caller owns any workspace.

## 6. Endpoints

All of these are under `/api`, carry `@ApiEnvelope(Dto)` so the frontend contract is typed, and use kebab-case paths.

| Endpoint | Gate | Frontend |
| --- | --- | --- |
| `POST /workspaces` | signed in; slug Zod/DTO refuses reserved words | PG11 |
| `GET /workspaces` (mine, with role and home view) | signed in | PG13, `roleHome()` |
| `GET /workspaces/:slug` | member | `[workspace]` layout |
| `PATCH /workspaces/:slug` (name, slug, currency, timezone, tolerance, default model) | `workspace.settings` | PG33 |
| `DELETE /workspaces/:slug` | Owner | PG33 |
| `GET /workspaces/:slug/members`, `GET …/members/:userId` | member | PG34, PG39 |
| `PATCH …/members/:userId` (role) / `DELETE …/members/:userId` | `member.role` / `member.remove` + Admin limit | PG34 |
| `PATCH …/members/me` (home view) | member | BR31 |
| `POST`/`GET`/`DELETE …/invitations` | `member.invite` | PG34 |
| `GET /invitations/:token`, `POST /invitations/:token/accept` | public / signed in | PG10 |
| `POST …/ownership-transfer`, `POST …/ownership-transfer/accept`, `DELETE …/ownership-transfer` | Owner / receiver / Owner | PG33 |
| `GET …/audit-events` (paginated) | `audit.read` | PG33 |

## 7. Tests (definition of done)

- Unit: `can()` against every row of the §2 matrix (table-driven) and the Admin-limit cases.
- Integration (Testcontainers): the second-Owner insert fails on the partial index; concurrent accepts of one invitation yield exactly one membership; a slug rename creates an alias that 308s and stops after its expiry.
- E2E: a user can't read another workspace (404 for unknown and foreign slugs alike); a Viewer gets 403 on `plan.edit`; an Admin can't promote to Admin; a mismatched-email accept is refused.

## 8. Decisions for the owner

1. **Slug rules.** 3–48 characters, `[a-z0-9-]`, generated from the name with a nanoid suffix when taken (proposed).
2. **Re-inviting a pending address** replaces the token and resets the expiry (proposed), rather than returning 409.
3. **The old Owner after a transfer** becomes Admin (proposed), rather than leaving.
4. **Support role enum** lands in this migration (proposed) or waits for S8.

Approved as proposed on 2026-12-02, with these owner decisions added:

5. **Email verification links live 24 hours** (password reset links stay at 1 hour).
6. **The audit log starts in S2** as one append-only `AuditEvent` table (a database trigger refuses UPDATE and DELETE) behind `AuditService`. It records auth events (password reset requested and completed, password changed, email verified, sign-out everywhere) with a null `workspaceId`, and the workspace, membership, invitation and ownership events above. `action` is a string checked against `AUDIT_ACTIONS` in code, so S7 adds actions without a migration. `actorKind` gains `USER` (in place of `MEMBER`, since auth events have no workspace) and `ANONYMOUS` (a reset requested while signed out).

**Build notes (2026-12-04):**

- **Restore.** `GET /workspaces/restorable` lists the workspaces the caller owns that were deleted in the last 30 days (`WORKSPACE_RECOVERY_DAYS`, BR19). `POST /workspaces/:slug/restore` clears `deletedAt` and audits `workspace.restored`; it is Owner only and answers 404 otherwise.
- **Invitations for me (PG13).** `GET /invitations/mine` lists the open invitations to the caller's email. `POST /invitations/mine/:id/accept` accepts one by id, since the raw token is never stored.
- **Audit read.** It takes `sort` (`at`, `action`, `actorKind`) and `dir`, and each event carries `actorLabel`.
- **Health pacing.** `WorkspaceHealthDto.pacing` is the BR10 `PacingState` enum (`ON_PACE`, `AHEAD`, `BEHIND`, `OVER_BUDGET`, `NOT_STARTED`, `ENDED`, `DATA_DELAYED`, `NO_TARGET`) and stays null until budgets exist (S5). `hasFailure` is true when a live connection is Expired or in Error.
