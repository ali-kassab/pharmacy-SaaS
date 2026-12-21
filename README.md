# pharmacy-SaaS

Multi-tenant pharmacy SaaS platform for pharmacies in Egypt: NestJS + TypeScript backend, PostgreSQL + Prisma, REST API only. Arabic (RTL) is the primary locale, English the secondary, EGP the primary currency.

This repository currently contains the backend foundation only (task T-001): project scaffold, configuration, health check, tests and CI. No domain modules, models, migrations or authentication exist yet.

## Requirements

- Node.js 22 or newer
- npm 10 or newer
- Docker (for the local PostgreSQL used by the integration tests)

## Setup

```bash
npm ci
cp .env.example .env
docker compose up -d
npm run prisma:generate
npm run db:migrate
```

`.env` is git-ignored. Never commit it. `.env.example` documents the required variables and contains no secrets.

## Run

```bash
npm run build          # compile to dist/
npm start              # run the compiled API from dist/
npm run dev            # recompile on change (run `npm start` in a second terminal)
```

The API listens on `PORT` (default 3000).

## Check

```bash
curl -i http://localhost:3000/health
```

`200` with `{"status":"ok", ...}` means the application and the database are both up. `503` with `"status":"error"` means the database is unreachable.

## Test

```bash
npm run test              # unit tests (no database needed)
npm run test:integration  # integration tests (requires DATABASE_URL to a running PostgreSQL)
npm run lint              # ESLint
npm run typecheck         # TypeScript, strict, no emit
npm run format:check      # Prettier
```

The integration suite creates and deletes its own rows, but it needs the schema applied first
(`npm run db:migrate`). Integration tests boot the real application against a real PostgreSQL; point `DATABASE_URL` at the compose database before running them:

```bash
docker compose up -d
DATABASE_URL='postgresql://pharmacy@localhost:5432/pharmacy?schema=public' npm run test:integration
```

## Database migrations

`prisma/migrations/` holds the migration history and is committed. `npm run db:migrate` applies it
(`prisma migrate deploy`, the same command CI runs); `npm run db:migrate:dev` creates a new migration
during development. Never edit an applied migration; add a new one.

## Tenant isolation

Two layers are in place. Composite foreign keys make a cross-tenant link impossible in the schema, and
Row-Level Security policies restrict every tenant table to the transaction-local setting
`app.tenant_id`, so a connection without a tenant sees no tenant rows at all.

RLS only applies to a non-superuser connection. The application must therefore connect as the
restricted role `pharmacy_app`, which the migrations create; the owner connection used by migrations
and by the integration fixtures bypasses the policies by design. `test/integration/rls.spec.ts` proves
the isolation, including under concurrent pooled connections.

Nothing yet sets `app.tenant_id` at runtime: that is the tenant-context resolver, which is an open
owner decision.

## Tenant context

Tenant-scoped endpoints require two headers:

- `x-dev-user-id`: the authenticated user. This is a development stand-in until real authentication
  exists, and the application refuses to start when `NODE_ENV=production`.
- `x-tenant-id`: the pharmacy the client is asking for. It is a claim, never authority: the backend
  checks an ACTIVE membership of that user in that tenant before anything runs.

A missing user gives 401, a missing tenant selection gives 400, and a tenant the user is not a member
of gives 403. There is no default tenant and no single-tenant mode. The tenant is set on the database
session with `set_config(..., true)` inside the same transaction that runs the query, so it cannot
leak into the next request on a pooled connection.

```bash
curl -s http://localhost:3000/branches \
  -H 'x-dev-user-id: <user-uuid>' \
  -H 'x-tenant-id: <tenant-uuid>'
```

## Endpoints

| Method | Path                                 | Notes                                                                                               |
| ------ | ------------------------------------ | --------------------------------------------------------------------------------------------------- |
| GET    | `/health`                            | Application and database status; no tenant context needed                                           |
| GET    | `/branches`                          | Branches of the resolved tenant                                                                     |
| GET    | `/branches/:id`                      | One branch; another tenant's branch is reported as 404                                              |
| POST   | `/branches`                          | `{ name, code }`; code is unique per tenant and returns 409 on a duplicate                          |
| PATCH  | `/branches/:id`                      | `{ name?, code?, status? }`; unknown fields refused, every change audited                           |
| GET    | `/products`                          | Products of the resolved tenant                                                                     |
| GET    | `/products/:id`                      | One product; another tenant's product is reported as 404                                            |
| POST   | `/products`                          | `{ name, unit, sellPrice, barcode?, medicineId? }`; 409 on duplicate name or barcode                |
| PATCH  | `/products/:id`                      | `{ name?, unit?, sellPrice?, barcode?, medicineId?, isActive? }`; `null` clears barcode or medicine |
| GET    | `/branches/:branchId/stock`          | Quantities at that branch, with product name and unit                                               |
| POST   | `/branches/:branchId/stock/receive`  | `{ productId, quantity, batchNumber?, expiryDate?, referenceType?, referenceId? }`                  |
| POST   | `/branches/:branchId/stock/adjust`   | `{ productId, quantityDelta, reason, note? }`; a negative result is refused with 409                |
| POST   | `/branches/:branchId/stock/transfer` | `{ productId, toBranchId, quantity }`; both movements in one transaction, 409 if stock is short     |

Branch creation writes an audit record in the same transaction as the branch itself. Request bodies
are validated by hand rather than with `class-validator`, which is a dependency the owner has not
approved; see `src/branches/branches.dto.ts`.

## Continuous integration

`.github/workflows/ci.yml` runs install, Prisma client generation, formatting, lint, type-check, unit tests, integration tests (against a PostgreSQL service container) and the build on every push and pull request to `main`.

## API conventions

Every response carries an `X-Request-Id`, and every error uses one body shape, documented in
`docs/api-conventions.md`. Both are wired globally, so a new endpoint inherits them.

## Data model

`docs/data-model.md` classifies every entity as global, tenant-scoped or branch-scoped, and records the
identifier, money, timestamp and deletion policies that the schema follows. Read it before adding a
model or a migration.

## Project rules

The authoritative engineering baseline is the project owner's specification (version 1.0, 19 December 2026). Work proceeds in strict phase gates, one small verifiable task per three-hour cycle, with the progress log in `PROGRESS.md` as the handover record.
