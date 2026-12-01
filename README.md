# Tidemark

API

*The backend the Tidemark platform is built on.*

**Status: in early development.** The foundation below is in place; the product domain is not built yet. The database schema holds only a `User` model, so the routes that exist today cover accounts, auth, user stats and health.

## What's in place

- **Layered architecture:** controller → service → repository → Prisma, with guards, decorators and auth types shared from `src/common/security` and one-way module imports enforced by ESLint.
- **Auth:** `POST /api/auth/register` and `POST /api/auth/login` issue RS256-signed JWTs (Passport JWT strategy). Only the API holds the private key; a frontend gets the public key and can verify tokens but not mint them. Auth routes are rate-limited to 10 requests per minute.
- **Roles:** `ADMIN` and `USER` roles with a `RolesGuard`; account status (`ACTIVE`, `PENDING`, `SUSPENDED`) on the user model.
- **Users:** CRUD on `/api/users` with pagination (`limit`/`offset`), UUID param validation and `GET /api/users/me`. Listing, creating and deleting users is admin-only. Passwords are hashed with bcrypt.
- **Stats:** admin-only `GET /api/stats/users/total` and `GET /api/stats/users/series`, cached in Redis with versioned invalidation on user writes.
- **Published OpenAPI contract:** DTOs are the source of validation and of `openapi.json`, which is committed and checked in CI (`pnpm openapi:check`). Every response uses one envelope, `{ statusCode, message, data, timestamp }`, and every error uses `{ statusCode, message, error, timestamp }`.
- **Config validation:** environment variables are parsed with Zod at startup; the app refuses to boot on invalid config.
- **Rate limiting and caching:** global throttling backed by Redis (atomic Lua increment), with in-memory fallbacks when `REDIS_URL` is unset.
- **Observability:** `X-Request-ID` on every response, structured Pino logs, Prometheus metrics and a live readiness check on a separate admin port, and OpenTelemetry traces (HTTP, Express, `pg`) exported over OTLP.
- **Tests and CI:** unit tests, HTTP end-to-end tests that run without Docker, and integration tests against real Postgres and Redis via Testcontainers. GitHub Actions runs type-check, lint, all test suites, the contract check and a Docker image build.
- **Docker:** a multi-stage `Dockerfile` and a `compose.yaml` that starts Postgres, Redis, a migration step, the API and Jaeger.

## Stack

| Layer | Choice |
| --- | --- |
| Runtime | Node 22, TypeScript |
| Framework | NestJS 11 (Express) |
| Database | PostgreSQL 17, Prisma 7 (`@prisma/adapter-pg`) |
| Cache and throttling | Redis 7 (`ioredis`), `@nestjs/throttler` |
| Auth | `@nestjs/jwt`, Passport JWT, RS256, bcrypt |
| Validation | `class-validator`, `class-transformer`, Zod (env) |
| API docs | `@nestjs/swagger` (OpenAPI) |
| Observability | Pino, `prom-client`, OpenTelemetry, Jaeger |
| Testing | Jest, Supertest, Testcontainers |
| Package manager | pnpm 12 |

## Getting started

### Prerequisites

- Node 22+ and pnpm 12+
- PostgreSQL (or Docker)
- Redis is optional locally; without `REDIS_URL`, caching and throttling use in-memory stores

### Install

```bash
pnpm install
```

`postinstall` runs `prisma generate`, which writes the client to `generated/prisma`.

### Environment and keys

```bash
cp .env.example .env
pnpm keys:generate
```

`keys:generate` prints a fresh 2048-bit RSA key pair as base64-encoded PEM. Paste `JWT_PRIVATE_KEY` and `JWT_PUBLIC_KEY` into this project's `.env`. If a frontend verifies tokens, give it `JWT_PUBLIC_KEY` only. Rotating the pair signs every existing session out.

Set `DATABASE_URL` to your PostgreSQL instance.

### Migrate and seed

No migrations are committed yet, so the first run creates the initial one from the schema:

```bash
pnpm exec prisma migrate dev
pnpm db:seed
```

The seed creates `admin@example.com` / `password123` and 20 member accounts.

### Run

```bash
pnpm start:dev
```

- API: `http://localhost:5400/api`
- Swagger UI: `http://localhost:5400/api/docs`
- Metrics: `http://localhost:6060/metrics`
- Readiness: `http://localhost:6060/ready`

### With Docker

```bash
docker compose up --build
docker compose run --rm --entrypoint pnpm migrate db:seed
```

Compose starts Postgres and Redis, runs `prisma migrate deploy`, then boots the API and Jaeger (UI on `http://localhost:16686`). It reads `.env` for the JWT keys. `migrate deploy` only applies committed migrations, so create one first (see above).

## Environment

| Name | Purpose |
| --- | --- |
| `NODE_ENV` | Runtime mode (`development`, `production`, `test`) |
| `DATABASE_URL` | PostgreSQL connection string (required) |
| `REDIS_URL` | Redis connection for caching and throttling; in-memory fallback when unset |
| `JWT_PRIVATE_KEY` | Base64-encoded PEM private key that signs tokens (required) |
| `JWT_PUBLIC_KEY` | Base64-encoded PEM public key that verifies tokens (required) |
| `PORT` | Public API port |
| `ADMIN_PORT` | Admin server port for metrics and readiness; must differ from `PORT` |
| `FRONTEND_URL` | Allowed frontend origin |
| `THROTTLE_LIMIT` | Global requests per minute per client |
| `OTEL_SERVICE_NAME` | Service name on exported traces |
| `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` | OTLP HTTP endpoint for traces; tracing export is off when unset |

## Scripts

| Script | What it does |
| --- | --- |
| `pnpm start:dev` | Run the API in watch mode |
| `pnpm start:debug` | Run in watch mode with the debugger attached |
| `pnpm start` | Run the API once |
| `pnpm build` | Compile to `dist/` |
| `pnpm start:prod` | Run the compiled build |
| `pnpm keys:generate` | Generate an RS256 key pair |
| `pnpm db:seed` | Seed the database |
| `pnpm openapi` | Regenerate `openapi.json` |
| `pnpm openapi:check` | Fail if `openapi.json` is out of date |
| `pnpm type-check` | Type-check without emitting |
| `pnpm lint` | Lint `src`, `test` and `scripts` |
| `pnpm format` | Format with Prettier |
| `pnpm test` | Unit tests |
| `pnpm test:watch` | Unit tests in watch mode |
| `pnpm test:cov` | Unit tests with coverage |
| `pnpm test:debug` | Unit tests under the Node inspector |
| `pnpm test:e2e` | HTTP end-to-end tests (no Docker needed) |
| `pnpm test:integration` | Integration tests against Postgres and Redis via Testcontainers |
| `pnpm bench` | Build and run the HTTP benchmark |
