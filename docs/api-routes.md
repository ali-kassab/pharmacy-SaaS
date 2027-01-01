# Routes

Every route the API serves, what it takes and what it returns. This is the index a front end works from; the
reasoning behind each reading lives in `PROGRESS.md` and the conventions it follows live in `api-conventions.md`.

All routes are tenant-scoped: the request carries `x-dev-user-id` and `x-tenant-id`, the guard resolves the tenant,
and every query inside runs with `app.tenant_id` set for row-level security. Responses wrap their payload in
`{ "data": ... }` except where a route returns nothing.

## Health

| Method | Path      | Takes | Returns      |
| ------ | --------- | ----- | ------------ |
| GET    | `/health` | none  | `{ status }` |

## Branches

| Method | Path            | Takes             | Returns                 |
| ------ | --------------- | ----------------- | ----------------------- |
| GET    | `/branches`     | none              | The pharmacy's branches |
| GET    | `/branches/:id` | UUID              | One branch              |
| POST   | `/branches`     | name, code        | The branch, `201`       |
| PATCH  | `/branches/:id` | any of name, code | The branch              |

## Staff, at one branch

| Method | Path                                | Takes                   | Returns                                                                                                           |
| ------ | ----------------------------------- | ----------------------- | ----------------------------------------------------------------------------------------------------------------- |
| GET    | `/branches/:branchId/staff`         | optional `includeEnded` | Who works there now, with membership status and roles, `200`; `includeEnded=true` adds the assignments that ended |
| POST   | `/branches/:branchId/staff`         | userId                  | The member on that branch, `201`; a repeat changes nothing                                                        |
| DELETE | `/branches/:branchId/staff/:userId` | UUID                    | The assignment, closed with the moment it ended, `200`                                                            |

## Roles, and who holds them

| Method | Path                        | Takes             | Returns                                                               |
| ------ | --------------------------- | ----------------- | --------------------------------------------------------------------- |
| GET    | `/roles`                    | none              | The pharmacy's roles, with how many members hold each, `200`          |
| POST   | `/roles`                    | name, description | The role, `201`; a name already used is refused, `409`                |
| GET    | `/members/:userId`          | UUID              | One member: their roles and every branch they have been put on, `200` |
| GET    | `/members/:userId/activity` | window, limit     | What that member did, newest first, from the audit log, `200`         |

## Activity at one branch

| Method | Path                             | Takes                                          | Returns                                                             |
| ------ | -------------------------------- | ---------------------------------------------- | ------------------------------------------------------------------- |
| GET    | `/branches/:branchId/activity`   | window, limit, optional actorUserId and action | What happened at that branch, newest first, `200`                   |
| POST   | `/members/:userId/roles`         | roleId                                         | The member's roles after the grant, `201`; a repeat changes nothing |
| DELETE | `/members/:userId/roles/:roleId` | UUID                                           | The member's roles after the revocation, `200`                      |

A role is the pharmacy's own name for a job. It carries no permission yet: the permission catalogue exists in the data
model and is empty, so a role records what a person is in this pharmacy and grants nothing.

## Products and price quotes

| Method | Path                 | Takes                             | Returns                            |
| ------ | -------------------- | --------------------------------- | ---------------------------------- |
| GET    | `/products`          | none                              | Products                           |
| GET    | `/products/:id`      | UUID                              | One product                        |
| POST   | `/products`          | name, unit, sell price, flags     | The product, `201`                 |
| PATCH  | `/products/:id`      | any of the product fields         | The product                        |
| GET    | `/price-quotes`      | optional product and supplier     | Quotes, cheapest first             |
| GET    | `/price-quotes/best` | none                              | The best current price per product |
| POST   | `/price-quotes`      | supplier, product, unit cost, day | The quote, `201`                   |
| PATCH  | `/price-quotes/:id`  | any of the quote fields           | The quote                          |
| DELETE | `/price-quotes/:id`  | UUID                              | Nothing; a quote commits nothing   |

## Customers

| Method | Path                           | Takes                      | Returns                                                      |
| ------ | ------------------------------ | -------------------------- | ------------------------------------------------------------ |
| GET    | `/customers`                   | optional search            | Customers                                                    |
| GET    | `/customers/:id`               | UUID                       | One customer                                                 |
| POST   | `/customers`                   | name, phone, optional note | The customer, `201`                                          |
| PATCH  | `/customers/:id`               | any of the customer fields | The customer                                                 |
| GET    | `/customers/:id/credits`       | none                       | Their store credit: the balance and every note               |
| POST   | `/customers/:id/credits`       | branch, amount, reason     | The credit and the new balance, `201`                        |
| GET    | `/customers/:id/sales`         | window, limit              | Their sales, newest first                                    |
| GET    | `/customers/:id/sales/history` | window                     | Their purchases added up: count, total, last visit, products |

## Sales, at one branch

| Method | Path                                     | Takes                                                                | Returns                                              |
| ------ | ---------------------------------------- | -------------------------------------------------------------------- | ---------------------------------------------------- |
| GET    | `/branches/:branchId/sales`              | window, customer, limit                                              | Sales, newest first                                  |
| GET    | `/branches/:branchId/sales/summary`      | window                                                               | Count, gross, discounts, net for the window          |
| GET    | `/branches/:branchId/sales/by-product`   | window                                                               | Quantity and money per product                       |
| GET    | `/branches/:branchId/sales/by-day`       | window                                                               | Count and money per Cairo day                        |
| GET    | `/branches/:branchId/sales/voided`       | window                                                               | Voided sales with who voided them and when           |
| GET    | `/branches/:branchId/sales/:id`          | UUID                                                                 | One sale with its lines                              |
| POST   | `/branches/:branchId/sales`              | optional customer, lines, optional batch per line, optional payments | The sale, `201`; the stock leaves in the same breath |
| POST   | `/branches/:branchId/sales/:id/void`     | none                                                                 | The voided sale, `200`; the stock returns            |
| POST   | `/branches/:branchId/sales/:id/returns`  | lines, reason, optional refund method                                | The return, `201`; the stock returns to its batches  |
| POST   | `/branches/:branchId/sales/:id/payments` | payments                                                             | The sale, `200`; a sale that had no tender recorded  |

## Stock, at one branch

| Method | Path                                       | Takes                                                 | Returns                                                                         |
| ------ | ------------------------------------------ | ----------------------------------------------------- | ------------------------------------------------------------------------------- |
| GET    | `/branches/:branchId/stock`                | none                                                  | Quantity per product                                                            |
| GET    | `/branches/:branchId/stock/batches`        | product, expiry filters                               | Batches with expiry                                                             |
| GET    | `/branches/:branchId/stock/movements`      | product, window, limit                                | Movements, newest first                                                         |
| GET    | `/branches/:branchId/stock/low`            | threshold (required), limit                           | Products at or below the threshold, lowest first                                |
| GET    | `/branches/:branchId/stock/ledger`         | product (required), window                            | One product's movements with the quantity after each                            |
| POST   | `/branches/:branchId/stock/receive`        | product, quantity, optional batch                     | The stock line, `201`; an expired batch is refused                              |
| POST   | `/branches/:branchId/stock/transfer`       | product, quantity, to branch                          | The stock line, `200`                                                           |
| POST   | `/branches/:branchId/stock/adjust`         | product, quantity, reason                             | The stock line, `200`                                                           |
| POST   | `/branches/:branchId/stock/takes`          | lines of product, optional batch and counted quantity | The count, `201`: what the books said, what was counted, the difference applied |
| GET    | `/branches/:branchId/stock/takes/:id`      | UUID                                                  | One stocktake with its lines                                                    |
| GET    | `/branches/:branchId/stock/reconciliation` | limit                                                 | Where the shelf and its batches disagree, biggest first, `200`                  |

## Expenses, at one branch

| Method | Path                           | Takes                                           | Returns                                       |
| ------ | ------------------------------ | ----------------------------------------------- | --------------------------------------------- |
| GET    | `/branches/:branchId/expenses` | window, limit                                   | What the branch paid out, cash and card apart |
| POST   | `/branches/:branchId/expenses` | category, amount, method, optional day and note | The expense, `201`                            |

## Purchase orders

| Method | Path                                             | Takes                         | Returns                          |
| ------ | ------------------------------------------------ | ----------------------------- | -------------------------------- |
| GET    | `/purchase-orders/open`                          | none                          | Every open order across branches |
| GET    | `/branches/:branchId/purchase-orders`            | status, supplier, window      | Orders                           |
| GET    | `/branches/:branchId/purchase-orders/open`       | none                          | The branch's open orders         |
| GET    | `/branches/:branchId/purchase-orders/:id`        | UUID                          | One order with its lines         |
| POST   | `/branches/:branchId/purchase-orders`            | supplier, expected day, lines | The order, `201`                 |
| PUT    | `/branches/:branchId/purchase-orders/:id/lines`  | the whole set of lines        | The order; drafts only           |
| POST   | `/branches/:branchId/purchase-orders/:id/send`   | none                          | The sent order, `200`            |
| POST   | `/branches/:branchId/purchase-orders/:id/cancel` | none                          | The cancelled order, `200`       |

## Suppliers, invoices, payments and credit notes

| Method | Path                                 | Takes                                           | Returns                                     |
| ------ | ------------------------------------ | ----------------------------------------------- | ------------------------------------------- |
| GET    | `/suppliers`                         | none                                            | Suppliers                                   |
| GET    | `/suppliers/:id`                     | UUID                                            | One supplier                                |
| GET    | `/suppliers/:id/overview`            | none                                            | What is on the way and what they charge now |
| POST   | `/suppliers`                         | name, contact fields                            | The supplier, `201`                         |
| PATCH  | `/suppliers/:id`                     | any of the supplier fields                      | The supplier                                |
| GET    | `/purchase-invoices`                 | supplier, window, limit                         | Invoices with paid, credited and owed       |
| GET    | `/purchase-invoices/:id`             | UUID                                            | One invoice with its lines                  |
| POST   | `/purchase-invoices`                 | branch, supplier, number, day, lines            | The invoice, `201`                          |
| GET    | `/supplier-payments`                 | supplier, window, limit                         | Payments with what each has allocated       |
| GET    | `/supplier-payments/:id`             | UUID                                            | One payment                                 |
| POST   | `/supplier-payments`                 | supplier, amount, day, method, optional invoice | The payment, `201`                          |
| GET    | `/supplier-payments/:id/allocations` | UUID                                            | What the payment settled                    |
| POST   | `/supplier-payments/:id/allocations` | invoice, amount                                 | The allocation, `201`                       |
| GET    | `/purchase-credit-notes`             | supplier, invoice, window, limit                | Credit notes                                |
| GET    | `/purchase-credit-notes/:id`         | UUID                                            | One credit note                             |
| POST   | `/purchase-credit-notes`             | supplier, invoice, number, day, amount, reason  | The credit note, `201`                      |

## Reports

| Method | Path                                | Takes                                          | Returns                                                                                                                                |
| ------ | ----------------------------------- | ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/reports/days`                     | window                                         | The pharmacy's takings per Cairo day                                                                                                   |
| GET    | `/reports/branches`                 | window                                         | Takings per branch                                                                                                                     |
| GET    | `/reports/branches/:id/day-close`   | date, default today                            | One branch's day: takings, tenders, refunds, the cash expected, the untendered sales behind the gap, the count, voids, shelf movements |
| GET    | `/reports/branches/:id/profit`      | window, default today                          | Takings less refunds, the cost of the goods less what came back, expenses, and the profit between them                                 |
| POST   | `/reports/branches/:id/cash-counts` | counted amount, optional date, window and note | The count, `201`: counted, expected, difference, window                                                                                |
| GET    | `/reports/cashiers`                 | window                                         | Takings per user                                                                                                                       |
| GET    | `/reports/sales-products`           | window                                         | What sold per product                                                                                                                  |
| GET    | `/reports/purchases`                | window                                         | What was bought per supplier and product                                                                                               |
| GET    | `/reports/payables`                 | optional supplier                              | What each supplier is owed                                                                                                             |
| GET    | `/reports/suppliers/:id/statement`  | window                                         | One supplier's account with a running balance                                                                                          |

## Audit

| Method | Path                           | Takes         | Returns                                       |
| ------ | ------------------------------ | ------------- | --------------------------------------------- |
| GET    | `/audit/:entityType/:entityId` | window, limit | What happened to that record, newest first    |
| GET    | `/audit/actions`               | none          | Every action the log can hold, with its words |

## What these routes do not cover yet

The counter, the buying and the readings over both are here, including the three that once waited on a decision:
receiving into a batch (`POST /branches/:branchId/stock/receive` with a batch number and an expiry), counter returns
(`POST /branches/:branchId/sales/:id/returns`), and counter payments, recorded with the sale or after it
(`POST /branches/:branchId/sales/:id/payments`).

What the specification names and this API does not have:

- **Prescriptions.** Recording and dispensing a prescription is subject to professional and legal requirements the
  owner has not set, so nothing here invents them.
- **Orders and delivery.** Order intake, preparation, courier assignment and status tracking.
- **Notifications.** Inventory, expiry, order and subscription alerts.
- **Subscription management and the super admin console.** Plans, renewals, branch and user limits, and the platform
  side of running a pharmacy business.
- **A dashboard.** The readings exist under `/reports`; there is no single aggregate a front end opens first.
- **Parked sales.** A suspended cart is in the data model and has no route yet.
- **Offline operation.** Section 7's outbox and conflict handling are designed and not built, and the policy it needs
  is not approved.
- **Real authentication and authorization.** The development user header stands in for a signed-in user, and the
  application refuses to start with `NODE_ENV=production`. Roles are stored and nothing enforces them.
- **Tax on a sale.** A purchase invoice carries the supplier's tax total as given; a sale records none, because the
  Egyptian tax treatment of medicines is a professional question the owner has not answered.
