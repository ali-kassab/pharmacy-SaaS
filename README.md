# pharmacy-SaaS

A multi-tenant backend for a pharmacy in Egypt: the counter, the stock, the buying, and the readings a pharmacist
takes off them. One REST API in NestJS and TypeScript, one PostgreSQL database with row-level security, money in EGP
as decimal, Arabic-first. It does the work of a pharmacy's back office: a sale takes the stock off the shelf in the
same transaction that records the money, an expired batch is refused rather than sold, a return refunds the way the
customer paid, a supplier payment says which invoice it settled, and closing the day is one call that adds up the
tenders, the refunds, the expenses and the cash the drawer should hold.

It is an API, not an application: there is no screen yet. The five panels below are the API's own responses, rendered
from the walkthrough in [`docs/demo.md`](docs/demo.md), which is why they show what the software actually returns
rather than what a mock-up would.

<img src="docs/panels/day-close.svg" alt="The day's close: 70.00 taken in cash, 35.00 refunded, 35.00 expected in the drawer" width="820" />

<sub>**The day's close.** What the branch took in cash and on card, what it refunded, what it paid out, and the cash the
drawer should hold at the end. One call, `GET /reports/branches/:id/day-close`. The response is rendered, not a
screenshot of a running system, and it is the response `docs/demo.md` captured on 31 December 2026.</sub>

<img src="docs/panels/sale.svg" alt="A sale of two boxes for 70.00 EGP, paid cash" width="820" />

<sub>**A sale.** The price comes from the product, never from the request, and the stock leaves the shelf in the same
transaction that records the money. If either half fails, neither is written.</sub>

<img src="docs/panels/batches.svg" alt="Batches by expiry, with an expired batch flagged" width="820" />

<sub>**The shelf, soonest expiry first.** The first batch is expired and a sale will skip it rather than sell it. This is
the reading a pharmacist uses to decide what to return to the supplier.</sub>

<img src="docs/panels/reconciliation.svg" alt="Reconciliation: six products checked, no disagreements" width="820" />

<sub>**The shelf against its batches.** No disagreements is the good answer. When there is one, a count corrects the
books by writing a record, never by editing the old one.</sub>

881 tests: 450 unit and 431 integration, against a real PostgreSQL.

## See it work in a minute

```bash
cp .env.example .env
docker compose up -d          # PostgreSQL
npm ci && npm run prisma:generate && npm run db:migrate
npm run seed:demo             # a demo pharmacy: two branches, two staff, seven products, nine batches
npm run build && npm start    # the API on :3000
```

`seed:demo` prints the ids the API needs in two headers. With them, one sale and the day's close:

```bash
H=(-H 'x-dev-user-id: <userId>' -H 'x-tenant-id: <tenantId>' -H 'content-type: application/json')
curl -s "${H[@]}" -X POST http://localhost:3000/branches/<branchId>/sales \
  -d '{"lines":[{"productId":"<panadol>","quantity":"2"}],"payments":[{"method":"CASH","amount":"70.00"}]}'
curl -s "${H[@]}" http://localhost:3000/reports/branches/<branchId>/day-close
```

The day's close comes back with the takings, the tenders, the refunds, the cash the drawer should hold, and the sales
that recorded no tender:

```json
"taken": { "cash": "70.00", "card": "0.00", "total": "70.00" },
"refunded": { "cash": "35.00", "card": "0.00", "storeCredit": "0.00", "total": "35.00" },
"cashExpected": "35.00"
```

[`docs/demo.md`](docs/demo.md) is the same walkthrough with the real responses: the staff and their roles, the batch
list with an expired box flagged, a sale, a return, the day close, the low-stock reading and the reconciliation of the
shelf against its batches.

## What it covers

- **The counter.** A cart, a price taken from the product rather than the request, discounts, cash and card tenders,
  voiding a sale, and returns that refund the way the customer paid or give store credit when the sale cannot be found.
- **Stock.** Stock at a branch with its movement ledger, batches with expiry dates, transfers between branches, counts
  that correct the books by a record rather than an edit, and a reconciliation of the shelf against its batches.
- **Buying.** Suppliers, purchase orders, invoices, payments and the allocations that say which invoice a payment
  settled, credit notes, and a supplier's statement.
- **People.** Branches, staff assigned to them with the roles they hold, and an audit log of who did what.
- **The readings.** Takings by day, branch, product and user, a branch's day close, expenses and the drawer, profit,
  payables, and what was bought and sold.

Every route is listed in [`docs/api-routes.md`](docs/api-routes.md), which also says what is not built yet and why.
`DECISIONS.md` records the decisions behind the counter, `PROGRESS.md` is the handover record: one entry per cycle, what
changed, the checks and their exact results, and the risks left open.

## What the two ledgers guarantee

Two ledgers carry the history, and both are append-only at the database level: the application role holds no UPDATE or
DELETE grant on them, so a mistake cannot be quietly rewritten by a bug or by a person.

**The audit log** records who did what, to which record, in which branch, and when: 31 of the 35 mutating routes write
one, covering every act that touches money or master data, from a sale and its tenders to a supplier payment and the
invoice it settled, from a drawer count to an expense leaving the branch. Each entry is written inside the same
transaction as the row it describes, so a failed write leaves neither. `GET /branches/:branchId/activity` is the reading a
manager uses; the catalogue of actions and their plain-word descriptions is in `src/audit/audit-actions.ts`.

**The stock ledger** records every change to the shelf as a movement, never as an edit to a balance: a sale, a return, a
transfer, a receipt, an adjustment, a stocktake. The four stock routes write a movement per line rather than an audit
row, because the ledger already is the record of a stock change. On top of it sit batches with expiry dates, so the same
movement can say which box left which batch, and a reconciliation that adds the shelf up against its batches.

Money records follow the same rule: a sale, a purchase order, an invoice, a payment, a credit note, an allocation, an
expense, a customer credit, a cash count and a stocktake all refuse DELETE. A correction is a new record that says what
it corrects.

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

To see it actually serve a request end to end, `scripts/smoke.sh` starts the built API against the local database,
waits for it, and calls four routes: health, branches, the payables reading and a branch's day close. It needs
`DATABASE_URL`, `APP_DATABASE_URL` and a tenant to talk to; `scripts/smoke-fixtures.js` creates a throwaway tenant,
user, membership and branch and prints their ids, which the smoke script reads. Both are development aids, not part
of the API.

`200` with `{"status":"ok", ...}` means the application and the database are both up. `503` with `"status":"error"`
means the database is unreachable.

## Test

```bash
npm run test              # unit tests (no database needed)
npm run test:integration  # integration tests (requires DATABASE_URL to a running PostgreSQL)
npm run lint              # ESLint
npm run typecheck         # TypeScript, strict, no emit
npm run format:check      # Prettier
```

The integration suite creates and deletes its own rows, but it needs the schema applied first
(`npm run db:migrate`). Integration tests boot the real application against a real PostgreSQL; point `DATABASE_URL`
at the compose database before running them:

```bash
docker compose up -d
DATABASE_URL='postgresql://pharmacy@localhost:5432/pharmacy?schema=public' npm run test:integration
```

## Database migrations

`prisma/migrations/` holds the migration history and is committed. `npm run db:migrate` applies it
(`prisma migrate deploy`, the same command CI runs); `npm run db:migrate:dev` creates a new migration during
development. Never edit an applied migration; add a new one.

## Tenant isolation

<img src="docs/panels/tenancy.svg" alt="Two database roles, one shared schema, and the row-level security boundary between pharmacies" width="900" />

<sub>The tenancy model: the owner role writes the schema and bypasses the boundary by design, the application role is
subject to it, and the tenant is set on the connection inside the transaction.</sub>

Two layers are in place. Composite foreign keys make a cross-tenant link impossible in the schema, and Row-Level
Security policies restrict every tenant table to the transaction-local setting `app.tenant_id`, so a connection
without a tenant sees no tenant rows at all.

RLS only applies to a non-superuser connection. The application must therefore connect as the restricted role
`pharmacy_app`, which the migrations create; the owner connection used by migrations and by the integration fixtures
bypasses the policies by design. `test/integration/rls.spec.ts` proves the isolation, including under concurrent
pooled connections.

## Tenant context

Tenant-scoped endpoints require two headers:

- `x-dev-user-id`: the authenticated user. This is a development stand-in until real authentication exists, and the
  application refuses to start when `NODE_ENV=production`.
- `x-tenant-id`: the pharmacy the client is asking for. It is a claim, never authority: the backend checks an ACTIVE
  membership of that user in that tenant before anything runs.

A missing user gives 401, a missing tenant selection gives 400, and a tenant the user is not a member of gives 403.
There is no default tenant and no single-tenant mode. The tenant is set on the database session with
`set_config(..., true)` inside the same transaction that runs the query, so it cannot leak into the next request on a
pooled connection.

```bash
curl -s http://localhost:3000/branches \
  -H 'x-dev-user-id: <user-uuid>' \
  -H 'x-tenant-id: <tenant-uuid>'
```

## Money, quantities and dates

Money is stored and compared as decimal, never as a float: prices at four decimals, totals at two, quantities at
three. A `DATE` column is compared as whole days in the display timezone rather than as an instant, because an
instant truncates to the previous day and shifts every window by one. Both rules are in `docs/data-model.md`.

## What is deliberately not built

Three things the specification names are waiting on a decision rather than on code, and each is named in
`docs/api-routes.md` with what it is waiting for: receiving a purchase order into batches, customer returns, and
counter payments. Owner decisions D2 (offline invoice numbering), D3 (the medicine catalogue source) and D4
(subscription payments) are open in `docs/data-model.md`. Nothing in the API pretends otherwise: a sale records no
tender, and the day close says so in its own response.

## What I would do next

Three things I know are weak, written down rather than tidied away. They are in `PROGRESS.md` with the cycle that found
them.

1. **Nothing forces a new mutation to be audited.** The coverage above is true because every route was read and checked,
   not because anything enforces it. A new money route can ship with no audit entry and every test still passes. The fix
   is a check over the source that fails when a service with a money-writing method has no audit call; it is not built.
2. **Stock is audited as movements, not as audit rows.** That is the right design, but it means a person investigating a
   stock change looks in the ledger while a person investigating anything else looks in the audit log. Two places, and
   nothing says so except this paragraph.
3. **The audit catalogue is a list, not a constraint.** `audit_log.action` is a text column, so a service can write an
   action that is not in `src/audit/audit-actions.ts` and the database will accept it. A test catches it in CI; the
   database does not catch it in production.

If the owner says what this pharmacy app should become, that decides the next work. Until then these three are the
honest answer to "what is left".

## Continuous integration

`.github/workflows/ci.yml` runs install, Prisma client generation, formatting, lint, type-check, unit tests,
integration tests (against a PostgreSQL service container) and the build on every push and pull request to `main`.

## API conventions

Every response carries an `X-Request-Id`, and every error uses one body shape, documented in
`docs/api-conventions.md`. Both are wired globally, so a new endpoint inherits them. Every route, with what it takes
and what it returns, is in `docs/api-routes.md`.

## Data model

`docs/data-model.md` classifies every entity as global, tenant-scoped or branch-scoped, and records the identifier,
money, timestamp and deletion policies that the schema follows. Read it before adding a model or a migration.

## Project rules

The authoritative engineering baseline is the project owner's specification (version 1.0, 19 December 2026). Work
proceeds in strict phase gates, one small verifiable task per cycle, with the progress log in `PROGRESS.md` as the
handover record. Money records are never edited or deleted: a mistake is corrected by another record.

## Commit identity

Commits are authored and committed as `Ali Kassab <alykassab.dev@gmail.com>`, which is the address GitHub binds to the
`ali-kassab` account. Two similar addresses exist and are not interchangeable:

- `alykassab.dev@gmail.com` is the identity this repository uses. a-l-y, then kassab, no second `a`.
- `alyakassab.software@gmail.com` is a different Google account. It carries the second `a` and the word `software`.

A commit authored with the second address is not attributed to the account this repository belongs to, so neither
address should be reconstructed from memory.
