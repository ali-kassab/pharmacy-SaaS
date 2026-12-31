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

| Method | Path                           | Takes         | Returns                                    |
| ------ | ------------------------------ | ------------- | ------------------------------------------ |
| GET    | `/audit/:entityType/:entityId` | window, limit | What happened to that record, newest first |

## What these routes do not cover yet

Three things the specification names are not here, each waiting on a decision rather than on code:

- **Receiving a purchase order into batches**, because which batch leaves the shelf on a sale is undecided.
- **Returns**, because how a refund is given is undecided. Voiding a sale is not a return: a void corrects a
  mistake at the counter, a return takes back goods a customer brings back.
- **Counter payments**, because the methods accepted are undecided. Until they exist, a sale records no tender, and
  the day close says so in its own response.
