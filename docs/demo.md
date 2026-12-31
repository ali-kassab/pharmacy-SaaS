# Sixty seconds with the demo pharmacy

This is the walkthrough a reviewer can run, with the responses this repository actually returned when it was written on
31 December 2026. Nothing here is illustrative: every block below is a captured response, trimmed to the fields worth
reading.

## Set up

Node.js 22 or newer, npm 10 or newer, and Docker for the local PostgreSQL.

```bash
cp .env.example .env
docker compose up -d
npm ci
npm run prisma:generate
npm run db:migrate
npm run seed:demo
```

`seed:demo` creates one demo pharmacy and prints the ids the API needs. It is safe to run twice: the second run writes
nothing and prints the same ids.

```json
{
  "seeded": true,
  "tenantId": "01a2cd55-8a15-7750-8ca1-53bfd8890d2e",
  "userId": "01a2cd55-8a16-77e1-b597-30a4153eedb3",
  "branchId": "01a2cd55-8a1d-70c3-9cdf-8609798d8bf3",
  "products": 7,
  "batches": 9
}
```

What it seeds: two branches, two staff members with an Owner and a Cashier role, a supplier, two customers, seven
products priced in EGP, and stock in nine batches, one of which has already expired and one of which expires within the
month. The shelf total of every product equals the sum of its batches, which is the invariant the reconciliation reading
checks.

Start the API in another terminal:

```bash
npm run build && npm start
```

Every tenant route takes the two ids as headers. In the commands below, `$U` is the user id and `$T` the tenant id from
`seed:demo`, and `$B` is the branch id.

```bash
H1="x-dev-user-id: $U"
H2="x-tenant-id: $T"
```

## 1. Is it up

```bash
curl -s http://localhost:3000/health
```

```json
{
  "status": "ok",
  "app": { "status": "up", "uptimeSeconds": 1 },
  "database": { "status": "up", "responseTimeMs": 0 },
  "timestamp": "2026-12-31T18:21:06.008Z"
}
```

## 2. Who works at the branch

```bash
curl -s "http://localhost:3000/branches/$B/staff" -H "$H1" -H "$H2"
```

```json
{
  "data": [
    {
      "fullName": "Dr. Mona Fahmy",
      "membershipStatus": "ACTIVE",
      "roles": ["Owner"]
    },
    {
      "fullName": "Karim Adel",
      "membershipStatus": "ACTIVE",
      "roles": ["Cashier"]
    }
  ]
}
```

## 3. What is on the shelf, soonest expiry first

```bash
curl -s "http://localhost:3000/branches/$B/stock/batches?limit=3" -H "$H1" -H "$H2"
```

```json
{
  "data": [
    {
      "productName": "Panadol 500mg, 24 tablets",
      "batchNumber": "PN-2411",
      "expiryDate": "2026-11-30",
      "quantity": "12.000",
      "expired": true
    },
    {
      "productName": "Augmentin 1g, 14 tablets",
      "batchNumber": "AG-2612",
      "expiryDate": "2027-01-31",
      "quantity": "8.000",
      "expired": false
    },
    {
      "productName": "Ventolin inhaler 100mcg",
      "batchNumber": "VT-2703",
      "expiryDate": "2027-03-31",
      "quantity": "6.000",
      "expired": false
    }
  ]
}
```

The first batch expired on 30 November. It is still on the shelf because it was received while it was good, and the sale
below will skip it rather than sell it.

## 4. A sale, paid cash

```bash
curl -s -X POST "http://localhost:3000/branches/$B/sales" -H "$H1" -H "$H2" \
  -H 'content-type: application/json' \
  -d '{"lines":[{"productId":"<panadol id>","quantity":"2"}],"payments":[{"method":"CASH","amount":"70.00"}]}'
```

```json
{
  "data": {
    "id": "01a2cd55-8ebd-7d61-9592-ec9069539985",
    "branchId": "01a2cd55-8a1d-70c3-9cdf-8609798d8bf3",
    "customerId": null,
    "customerName": null,
    "status": "COMPLETED",
    "subtotal": "70.00",
    "discountTotal": "0.00",
    "total": "70.00",
    "createdAt": "2026-12-31T18:21:06.110Z",
    "lines": [
      {
        "productId": "01a2cd55-8a21-7910-9e47-8f6ac089480f",
        "productName": "Panadol 500mg, 24 tablets",
        "quantity": "2.000",
        "unitPrice": "35.0000",
        "discount": "0.00",
        "lineTotal": "70.00"
      }
    ],
    "payments": [
      {
        "method": "CASH",
        "amount": "70.00"
      }
    ]
  }
}
```

The price is the product's, not the request's, and the stock leaves the shelf in the same transaction.

## 5. A return, refunded the way it was paid

```bash
curl -s -X POST "http://localhost:3000/branches/$B/sales/<sale id>/returns" -H "$H1" -H "$H2" \
  -H 'content-type: application/json' \
  -d '{"lines":[{"productId":"<panadol id>","quantity":"1"}],"reason":"customer brought one box back unopened","refundMethod":"CASH"}'
```

```json
{
  "data": {
    "id": "01a2cd55-8ef4-7150-9cd6-1bae0ec8a606",
    "saleId": "01a2cd55-8ebd-7d61-9592-ec9069539985",
    "branchId": "01a2cd55-8a1d-70c3-9cdf-8609798d8bf3",
    "refundMethod": "CASH",
    "refundAmount": "35.00",
    "reason": "customer brought one box back unopened",
    "createdAt": "2026-12-31T18:21:06.165Z",
    "lines": [
      {
        "productId": "01a2cd55-8a21-7910-9e47-8f6ac089480f",
        "productName": "Panadol 500mg, 24 tablets",
        "quantity": "1.000",
        "unitPrice": "35.0000",
        "discount": "0.00",
        "lineTotal": "35.00"
      }
    ]
  }
}
```

## 6. The day's close

```bash
curl -s "http://localhost:3000/reports/branches/$B/day-close" -H "$H1" -H "$H2"
```

```json
{
  "data": {
    "branchId": "01a2cd55-8a1d-70c3-9cdf-8609798d8bf3",
    "branchName": "Zamalek",
    "day": "2026-12-31",
    "saleCount": 1,
    "gross": "70.00",
    "discounts": "0.00",
    "net": "70.00",
    "firstSaleAt": "2026-12-31T18:21:06.110Z",
    "lastSaleAt": "2026-12-31T18:21:06.110Z",
    "voidCount": 0,
    "voidValue": "0.00",
    "stockMovementCount": 2,
    "taken": {
      "cash": "70.00",
      "card": "0.00",
      "total": "70.00"
    },
    "refunded": {
      "cash": "35.00",
      "card": "0.00",
      "storeCredit": "0.00",
      "total": "35.00"
    },
    "expenses": {
      "cash": "0.00",
      "card": "0.00",
      "total": "0.00"
    },
    "cashExpected": "35.00",
    "untendered": "0.00",
    "untenderedSales": [],
    "untenderedCount": 0,
    "cashReconciled": true,
    "cashCount": null,
    "cashCounts": [],
    "note": "Cash expected is cash taken, less cash refunded, less cash paid out. Card and store credit never touch the drawer. Sales that recorded no tender are counted in untendered and cannot be checked."
  }
}
```

## 7. What is running low

```bash
curl -s "http://localhost:3000/branches/$B/stock/low?threshold=10" -H "$H1" -H "$H2"
```

```json
{
  "data": [
    {
      "productId": "01a2cd55-8a23-7380-b7e7-7402fe9c8c7b",
      "productName": "Ventolin inhaler 100mcg",
      "unit": "inhaler",
      "quantity": "6.000",
      "threshold": "10.000",
      "shortfall": "4.000"
    },
    {
      "productId": "01a2cd55-8a22-7473-8046-4a4fbb0061ce",
      "productName": "Augmentin 1g, 14 tablets",
      "unit": "box",
      "quantity": "8.000",
      "threshold": "10.000",
      "shortfall": "2.000"
    }
  ]
}
```

## 8. Does the shelf still add up to its batches

```bash
curl -s "http://localhost:3000/branches/$B/stock/reconciliation" -H "$H1" -H "$H2"
```

```json
{
  "data": {
    "branchId": "01a2cd55-8a1d-70c3-9cdf-8609798d8bf3",
    "productsChecked": 6,
    "mismatchCount": 0,
    "truncated": false,
    "rows": []
  }
}
```

An empty list is the good answer: every product's shelf row equals the sum of its batches. A row here is a disagreement
a pharmacist can fix by counting, which is the reading the count then records.

## Where to go next

- `docs/api-routes.md` for every route, and what is not built yet.
- `DECISIONS.md` for the decisions behind the counter: which batch a sale takes, how a return is refunded, which payment
  methods exist, and how a person is placed at a branch.
- `PROGRESS.md` for the build record, one entry per cycle.
