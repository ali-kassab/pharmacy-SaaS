# Data model baseline

**Status:** the classification is implemented for the **tenancy and identity core** (T-003): `user`,
`business_tenant`, `branch`, `membership`, `role`, `permission`, `role_permission`, `membership_role`,
`membership_branch`, with composite foreign keys that make a cross-tenant link impossible. Every other
entity below is still a proposal and is implemented by its own later task. Row-Level Security is not
implemented yet.

**Authority:** specification version 1.0 (19 December 2026), sections 4 (multi-tenancy), 8 (functional
modules) and 9 (data and business rules). Where this document proposes a technical default, it says
so and names it as a proposal. Where the specification is silent, the item is listed in section 9
below as an open question for the owner rather than decided here.

---

## 1. The three scopes

Section 4 fixes a shared database with a shared schema: one PostgreSQL database, shared tables, one
`Business Tenant` per independent pharmacy business, one or more `Branch` rows per business.

| Scope             | Meaning                                                                | Rule                                                                                         |
| ----------------- | ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| **Global**        | Platform-wide reference data, owned by the platform, never by a tenant | Carries no `tenant_id`. Must never be filtered by tenant, and must never be tenant-specific. |
| **Tenant-scoped** | Belongs to one `BusinessTenant`                                        | Carries `tenant_id` on every row.                                                            |
| **Branch-scoped** | Belongs to one `Branch` of one tenant                                  | Carries `tenant_id` **and** `branch_id`. Branch scope always implies tenant scope.           |

Rules that follow from section 4 and apply to every table below:

1. `tenant_id` is never accepted from the client as authorisation. It is derived from an authenticated
   membership. While authentication is deferred (owner decision D1), the development resolver stands
   in for it and must refuse to start when `NODE_ENV=production`.
2. Cross-tenant relationships are prevented by composite foreign keys, so a row cannot point at a
   parent in a different tenant.
3. PostgreSQL Row-Level Security is the additional defence layer, not the primary one. Its design is
   validated against Prisma transactions and connection pooling before it is claimed to work.

## 2. Identity and access

| Entity                                          | Scope                                 | Notes                                                                                                                                                                                                               |
| ----------------------------------------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `User`                                          | Global                                | A person. One user may hold memberships in several businesses (section 4). Holds credentials and profile only; no tenant data.                                                                                      |
| `BusinessTenant`                                | Global (as the tenant root)           | One independent pharmacy business. The row other tenant records point at.                                                                                                                                           |
| `Branch`                                        | Tenant-scoped                         | A physical pharmacy branch of one business.                                                                                                                                                                         |
| `Membership`                                    | Tenant-scoped                         | Links `User` to `BusinessTenant`, and carries the role(s) held in that business. The source of tenant context after authentication.                                                                                 |
| `Role`                                          | Tenant-scoped                         | A named set of permissions inside one business (owner, manager, cashier, pharmacist, storekeeper…).                                                                                                                 |
| `Permission`                                    | Global                                | The catalogue of actions the platform understands. Reference data, not tenant data.                                                                                                                                 |
| `RoleAssignment` / membership–branch assignment | Tenant-scoped                         | Which branches a membership may operate, for branch-level access.                                                                                                                                                   |
| `AuditLog`                                      | Tenant-scoped, branch when applicable | Actor, tenant, branch, timestamp, action, entity reference (section 9). Implemented as `audit_log`: RLS-scoped, and append-only in the database because the application role holds no UPDATE or DELETE grant on it. |
| `Session` / refresh token (later)               | Global to the user                    | Added by the authentication task, not by this baseline.                                                                                                                                                             |

## 3. Catalogue

| Entity                         | Scope         | Notes                                                                                                                                                                                                                                                                                                                                        |
| ------------------------------ | ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Medicine` (central catalogue) | **Global**    | Platform-wide master with the attributes section 8 names: brand name, active ingredient, manufacturer, strength, dosage form, barcode, category. Implemented as `medicine`: no tenant_id, no RLS, because every tenant reads the same rows. No data exists until owner decision D3.                                                          |
| `MedicineCategory`             | **Global**    | Implemented as a flat `medicine_category` table. Active ingredient, dosage form and unit are stored as text attributes on `medicine` rather than as separate reference tables: the specification names them as attributes, and normalising them is a decision with search and comparison consequences that the owner has not been asked for. |
| `Product`                      | Tenant-scoped | Implemented as `product`: the tenant's own record, optionally linked to a global `Medicine`, with name, unit, barcode and the selling price as `numeric(14,4)`. Unique per tenant on name and on barcode. RLS-scoped. Branch-level price overrides remain open question 4.                                                                   |
| `ProductBarcode`               | Tenant-scoped | Not implemented: a product carries one optional barcode for now. Several barcodes per product become a table when a real pack needs it.                                                                                                                                                                                                      |
| `ProductPrice`                 | Tenant-scoped | Not implemented as a separate table: the selling price sits on `product` as `numeric(14,4)`. Price history belongs with the sales module, where a price change has a reason.                                                                                                                                                                 |

## 4. Inventory (branch-scoped)

Stock is physical, so it lives at a branch.

| Entity                                | Scope                                            | Notes                                                                                                                                                                                                |
| ------------------------------------- | ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `StockItem`                           | Branch                                           | Implemented as `stock_item`: one row per product per branch, quantity `numeric(14,3)`, unique on `(branch_id, product_id)`.                                                                          |
| `StockBatch`                          | Branch                                           | Implemented as `stock_batch`: batch number, expiry date, quantity; unique on `(branch_id, product_id, batch_number)`.                                                                                |
| `StockMovement`                       | Branch                                           | Implemented as `stock_movement`: signed quantity delta, a reason enum, and an optional reference to what caused it. Append-only in the database: the application role has no UPDATE or DELETE grant. |
| `Stocktake` / `StocktakeLine`         | Branch                                           | A counted stocktake and its lines, with the resulting adjustments expressed as movements.                                                                                                            |
| `StockTransfer` / `StockTransferLine` | Tenant, with `from_branch_id` and `to_branch_id` | A transfer spans two branches of the same tenant, so it is tenant-scoped with two branch references.                                                                                                 |

## 5. Sales, POS and returns (branch-scoped)

| Entity                                | Scope  | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------------------------------------- | ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Sale` (invoice)                      | Branch | Implemented as `sale`: subtotal, discount total and total as `numeric(14,2)`, status, created by and at. No invoice number column yet, because allocation is owner decision D2. The application role cannot delete a sale: a mistake is voided instead, which sets the status to VOIDED, returns the stock with a movement that names the void, and leaves the sale and its lines readable.                                                                                                                                                                                                                                                                                                                                                         |
| `SaleLine`                            | Branch | Implemented as `sale_line`: quantity `numeric(14,3)`, unit price `numeric(14,4)` copied at the time of sale, discount and line total.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `SalePayment`                         | Branch | Implemented as `sale_payment`: one tender against a sale, `method` one of `CASH` or `CARD`, amount `numeric(14,2)` and positive, created by and at. A sale may be paid in parts. The application role may insert and read but not update or delete: a wrong tender is corrected by another record.                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `SaleReturn` / `SaleReturnLine`       | Branch | Implemented as `sale_return` and `sale_return_line`: the sale returned against, `refund_method` one of `CASH`, `CARD` or `STORE_CREDIT`, the refund amount, the reason and who took it back; each line carries the quantity, the sale line's price and the discount prorated to that quantity. Returns reference the original sale and never delete or edit it; the application role may insert and read only.                                                                                                                                                                                                                                                                                                                                      |
| `CustomerCredit`                      | Branch | Implemented as `customer_credit`: store credit given to a customer, usually because a return could not be matched to a sale. The amount is `numeric(14,2)` with a database check that it is above zero, a required reason, the branch it was given at, and who gave it. A note is never edited or deleted by the application role, so the customer's credit is the sum of their notes. No stock moves: without the sale there is no way to know the box came off this shelf.                                                                                                                                                                                                                                                                        |
| `CashCount`                           | Branch | Implemented as `cash_count`: the Cairo day counted, what was counted `numeric(14,2)` with a check that it is not negative, what the day expected copied onto the row so the count keeps saying what it was checked against, the difference with a database check that it equals counted less expected, an optional note and who counted it. A count covers a window (`period_start`, `period_end` with a check that it is ordered): the whole day for a day close, a shift for a pharmacy that changes tills. A day may be counted more than once; the close reports the newest and lists them all. The application role may insert and read only: a count is corrected by counting again, not by editing.                                          |
| `Expense`                             | Branch | Implemented as `expense`: what the pharmacy paid out, with a free-text category of at most 40 characters, the amount `numeric(14,2)` with a check that it is above zero, the method that paid (`CASH` or `CARD`, the same enum the counter uses), the day it was spent as a `date`, an optional note and who recorded it. The category is free text because a pharmacy's costs are its own; a fixed list invented here would be too short or unused. It is stored lowercased with its spaces collapsed, so the list can group however the counter typed it. The application role may insert and read only.                                                                                                                                          |
| `StockTake` / `StockTakeLine`         | Branch | Implemented as `stock_take` and `stock_take_line`: the day of the count, an optional note and who counted, and one line per product, optionally naming a batch, with the quantity the books said, the quantity counted and the difference, with a database check that the difference equals counted less system and that a counted quantity is not negative. The difference is applied to the shelf with a movement of reason `ADJUSTMENT`, so the books are corrected by a record rather than an edit. A line that names a batch sets that batch to what was counted and moves the shelf total by the difference; a line without one sets the shelf total, which is the count of the whole product. The application role may insert and read only. |
| `SuspendedSale` / `SuspendedSaleLine` | Branch | Parked carts.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `IdempotencyKey`                      | Branch | Client-generated key per offline operation (section 7), unique per tenant, with the stored result so a retried operation cannot be applied twice.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

## 6. Purchasing and suppliers (tenant-scoped)

| Entity                                    | Scope                                  | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ----------------------------------------- | -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Supplier`                                | Tenant                                 | Implemented as `supplier`: name, phone, email, note, active flag; unique on `(tenant_id, name)`, so two pharmacies may buy from the same company and neither sees the other's terms.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `PurchaseOrder` / `PurchaseOrderLine`     | Tenant, with `branch_id` for delivery  | Implemented as `purchase_order` and `purchase_order_line`: status enum, ordered and expected dates, quantity `numeric(14,3)`, unit cost `numeric(14,4)`, line total `numeric(14,2)`. A draft is sent to the supplier or cancelled, and its lines can be rewritten while it is still a draft. A sent order is corrected by a reversing record, not cancelled, and the database refuses to change its lines. An order is never deleted.                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `PurchaseInvoice` / `PurchaseInvoiceLine` | Tenant, with `branch_id` for receiving | Implemented as `purchase_invoice` and `purchase_invoice_line`: the supplier's own number, unique per supplier inside the pharmacy, the invoice date and an optional due date, subtotal, discount, tax and total as `numeric(14,2)`, and an optional link to the purchase order it settles. Stock does not move here: receiving writes `StockBatch` and `StockMovement`. An invoice is never deleted; the application role may not remove it or a line.                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `SupplierPayment`                         | Tenant                                 | Implemented as `supplier_payment`: amount as `numeric(14,2)` with a database check that it is above zero, the day it was paid, a free-text method, an optional reference and note, and an optional link to the invoice it settles. A payment is never deleted; it is corrected by another record. What the payment settled lives in `SupplierPaymentAllocation`, so a payment may be recorded and left unallocated.                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `PurchaseCreditNote`                      | Tenant                                 | Implemented as `purchase_credit_note`: the supplier's own credit number, unique per supplier inside the pharmacy, the day it was issued, the amount as `numeric(14,2)` with a database check that it is above zero, a required reason, and the invoice it corrects. This is how an invoice is corrected, since an invoice is never edited: the credit is a second record, and the invoice then reports `creditedTotal` and owes `total - paid - credited`, never below zero. The application role may neither update nor delete a credit note.                                                                                                                                                                                                                                                                                                                                                  |
| `SupplierPaymentAllocation`               | Tenant                                 | Implemented as `supplier_payment_allocation`: one payment, one invoice and the amount that payment settled on it. A payment can settle several invoices and an invoice can be settled by several payments, so the amount lives here rather than on the payment. The sum of a payment's allocations may never exceed the payment, and no allocation may exceed what its invoice still owes, both enforced by the API while holding the payment and invoice rows; the database enforces that each allocation is above zero. Money above an invoice's total stays unallocated on the payment, which is where a prepayment or an overpayment lives until a later invoice takes it. A payment with no allocation is a normal state, not an error. The application role may insert and read an allocation but neither update nor delete it, so a wrong allocation is corrected by another allocation. |
| `SupplierPriceQuote`                      | Tenant                                 | Implemented as `supplier_price_quote`: one unit cost per supplier, product and day, with an optional validity date. The same product quoted by several suppliers is the comparison section 8 asks for. A quote commits nothing, so it may be corrected or removed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

## 7. Finance, employees, customers, prescriptions, orders, notifications

| Entity                                  | Scope                                | Notes                                                                                                                            |
| --------------------------------------- | ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| `CashRegister`                          | Branch                               | A till at a branch.                                                                                                              |
| `CashShift` / `ShiftClosing`            | Branch                               | Opening float, closing count, variance.                                                                                          |
| `Expense`                               | Tenant, branch when paid at a branch | Expenses and income entries.                                                                                                     |
| `EmployeeRecord`                        | Tenant, branch assignment            | Employment details that are not identity: job title, branch assignment, activity history. The person is a `User` + `Membership`. |
| `Customer`                              | Tenant                               | CRM profile; a person is not shared across businesses.                                                                           |
| `CustomerConsent`                       | Tenant                               | Consent for communication (section 8, CRM).                                                                                      |
| `LoyaltyAccount` / `LoyaltyTransaction` | Tenant                               | Points balance and history.                                                                                                      |
| `Prescription` / `PrescriptionLine`     | Branch                               | Recorded as data only. No dispensing logic, no interaction checking, no advice (sections 8 and 9; flagged in the gap report).    |
| `Order` / `OrderLine`                   | Branch                               | Customer order intake and status.                                                                                                |
| `CourierAssignment`                     | Branch                               | Delivery assignment and status tracking.                                                                                         |
| `Notification`                          | Tenant, branch when branch-specific  | Inventory, expiry, order and subscription alerts, with read state.                                                               |
| `Attachment`                            | Tenant, branch when branch-specific  | Metadata, object key, ownership and access metadata for S3-compatible storage (section 6). The bytes never live in PostgreSQL.   |

## 8. Subscription and platform administration

| Entity                                        | Scope            | Notes                                                                                                                        |
| --------------------------------------------- | ---------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `Plan` / `PlanFeature` / `PlanLimit`          | **Global**       | Platform-defined subscription plans, entitlements, branch and user limits. Gateway integration depends on owner decision D4. |
| `Subscription`                                | Tenant           | The business's current subscription, its period and its state.                                                               |
| `SubscriptionInvoice` / `SubscriptionPayment` | Tenant           | Billing records for the subscription.                                                                                        |
| `SuperAdminUser`                              | **Global**       | Platform staff, deliberately outside tenant memberships.                                                                     |
| `SupportNote` / `ServiceHealthRecord`         | Global or tenant | Platform support and service-health records (section 8, Super Admin).                                                        |

## 9. Identifier policy (proposal)

Section 9 requires one consistent strategy, documented before the first migration, with no arbitrary
mixing.

- **Primary keys:** UUID, generated by the application, stored as PostgreSQL `uuid`. Every table uses
  the same type, so no join compares different identifier types and no table depends on a sequence.
- **Version:** UUIDv7 (time-ordered) is proposed over UUIDv4, because insert locality matters for the
  high-volume tables (stock movements, sale lines) and it keeps identifiers unguessable. Prisma
  supports `@default(uuid(7))`; the column stays `uuid`, so a later switch to v4 is a generator change,
  not a migration of data.
- **Business numbers** (invoice numbers, purchase numbers, receipt numbers) are **not** primary keys.
  They are separate, human-readable, tenant-visible fields with their own uniqueness constraint. How
  they are allocated offline is owner decision D2 and is not decided here.
- **External identifiers** (barcodes, supplier references) are plain attributes, never primary keys.
- **No composite business keys** as primary keys.

## 10. Money, quantities, timestamps, naming (proposal)

- **Money:** Prisma `Decimal`, PostgreSQL `numeric`. Never floating point. Amounts `numeric(14,2)`;
  unit prices `numeric(14,4)` so a unit price and a line total can both be exact. EGP only; no
  multi-currency behaviour without approval.
- **Quantities:** `numeric(14,3)`, so partial packs are representable without deciding the policy now.
- **Timestamps:** `timestamptz(3)` everywhere, stored in UTC. Display timezone is a single documented
  constant (`Africa/Cairo`); no local-time storage, no per-row timezone column.
- **Naming:** tables and columns in `snake_case` through Prisma `@@map`/`@map`; Prisma models in
  PascalCase. Singular table names (`sale`, `stock_movement`).
- **Audit columns:** `created_at`, `updated_at`, `created_by`, `updated_by` on tenant and branch
  records; append-only tables carry `created_at`/`created_by` only.
- **Deletion:** no hard deletes of financial, inventory or audit records. Records are voided or
  reversed by a new record that references the original; the original is never edited or removed.

## 11. Tenant isolation, as implemented

Section 4 requires four layers. Their state after T-003 and T-004:

1. **Tenant columns.** `tenant_id` on every tenant table and `branch_id` on every branch table, both
   `NOT NULL`. Implemented.
2. **Composite foreign keys.** Children reference their parent on `(parent_id, tenant_id)`, so a row
   cannot point at a branch, role or membership in another tenant. Implemented and covered by
   integration tests that expect and receive the rejection.
3. **Application-level scoping.** Not implemented. This is the tenant-context resolver, which is
   owner decision D1 and has not been decided.
4. **Row-Level Security.** Implemented for the tenancy and identity core. Policies key on
   `app_current_tenant_id()`, which reads the transaction-local setting `app.tenant_id`. A connection
   that never set a tenant sees no tenant rows rather than all of them, and a write for another tenant
   is refused. `test/integration/rls.spec.ts` proves this, including twelve concurrent transactions on
   pooled connections, which is the validation section 4 demands before RLS may be called effective.

What RLS does not cover yet, stated plainly:

- **`user` and `permission` have no policy.** `permission` is global reference data. `user` is global
  identity, and access control for user rows belongs to the authentication task; until then the
  application role can read every user row. This is a real gap, not a design choice.
- **Superusers bypass RLS**, and so does the table owner. The application must therefore connect as
  the restricted role `pharmacy_app` in every environment for the policies to mean anything. That role
  is created by migration, but provisioning its credential in each environment is a deployment task
  that is still open.
- **Who sets `app.tenant_id`** is not decided here. Any resolver, development-only or real, sets it
  inside the transaction; that is the interface, and filling it is D1.

## 12. Open questions for the owner

None of these blocks this document; each blocks the entity named.

1. **Medicine catalogue source (D3).** Until decided, `Medicine` is a table with no data. Manual
   entry plus a demo seed flagged non-production is the recommendation already with the owner.
2. **Invoice numbering offline (D2).** Blocks the `Sale` number field only; the rest of `Sale` is
   unaffected.
3. **Tenant context before authentication (D1).** Blocks the resolver, not the schema.
4. **Branch-level price overrides.** Section 8 does not say whether one product may be priced
   differently per branch. Proposed default: tenant-level price only, branch overrides added later if
   the owner wants them.
5. **Employee records.** Section 8 lists employees and permissions, and section 4 puts membership at
   the business level. Proposed default: employment details are tenant-scoped with a branch
   assignment; salary and payroll are not in the specification and are not modelled.
6. **Prescriptions.** Modelled as recorded data only, with no dispensing or interaction logic, which
   is what sections 8 and 9 support and what the gap report flagged.
7. **Customer identity across businesses.** Proposed default: a `Customer` belongs to one business and
   is never shared between tenants, because sharing would move personal data across tenants.
