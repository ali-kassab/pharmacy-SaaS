# Decisions taken while the owner is unavailable

Three questions were put to the owner and are still open. Rather than leave the build standing still, each has been
answered here with the ordinary answer, the reasoning, and what would change if his answer differs. **These are
assumptions, not his decisions.** Each one is written so that changing it later is a contained change rather than a
rewrite, and each names the place in the code it touches.

## 1. Which batch a sale takes

**Decision:** a sale takes the earliest-expiring batch that has stock, and the operator can override it by naming a
batch on the line.

**Why:** expiry is the thing that costs a pharmacy money, so stock is sold in the order it will go off the shelf. That
is what every pharmacy does by hand already, and a system that does otherwise has to be argued with at the counter.

**What would change if he says the scanned box decides:** the batch would come from the barcode the operator scans
instead of from the expiry order, the override would become the normal path rather than the exception, and the
stock movement would carry the scanned batch. The reading of which batches are about to expire is unaffected.

**Where:** `src/sales/sales.service.ts` when it takes stock for a line, and the `batchId` on the stock movement.

**What it does now that it is built:** the sale walks the product's batches soonest expiry first and takes what it
needs from each, writing one stock movement per batch so the shelf's record says which box left. A batch whose expiry
day has passed is skipped: it is still on the shelf, it just cannot be sold, which is a safety rule rather than a stock
rule. A line can span batches when the first one runs out. Naming a `batchId` on a line overrides the order, and the
named batch is used or the sale is refused, never quietly swapped for another. When expired stock is the reason a
sale is refused, the refusal says so and names the batch and its date: "not enough stock" would send a pharmacist to
order more of something already sitting on the shelf. Voiding the sale puts the stock back
into the batches it came from, because the movements recorded where it went.

## 2. How a customer return is refunded

**Decision:** a return goes back to the original method when the original sale is found, and to store credit when it
is not, with the reason recorded on the return.

**Why:** refunding to the method that paid is what a customer expects and what an auditor checks; store credit is the
safe fallback when the sale cannot be identified, because it keeps the money in the pharmacy's books instead of
handing cash out against nothing.

**What would change if he says returns are always store credit, or always cash:** the refund branch disappears and the
return records one method. Nothing else in the model moves.

**Where:** the return record and the refund it writes, once counter payments exist to refund to.

**What it does now that it is built:** `sale_return` records a return against the sale it came from, with the refund
method, the amount, the reason and who took it back. The method is the sale's own tender when every tender agreed, and
`STORE_CREDIT` when the sale was split across cash and card or recorded no tender, because a split sale cannot say which
tender paid for the box that came back; the operator may name the method instead. The refund is the sale line's own
price and its own discount, prorated over the returned quantity, so a return can never give back more than was paid. A
product can be returned only up to what the sale still has unreturned, and the stock goes back to the batches it left,
read from the sale's own movements. The other half of the decision, a customer whose sale cannot be found, is
`customer_credit`: a note against the customer for the amount the pharmacist decides, with a required reason and the
branch it was given at, and no stock movement, because without the sale there is no way to know the box came off this
shelf. The customer's credit is the sum of their notes.

## 3. Which payment methods the counter accepts

**Decision:** cash and card, modelled as an enum so a third method is a value rather than a migration.

**Why:** those are the two a pharmacy in Egypt takes at the counter today, and an enum keeps the data honest without
closing the door. A closed list of two would be a business rule; a free-text method would be unreadable by any
report.

**What would change if he names more (a wallet, a bank transfer, insurance):** the value is added to the enum, which
is one migration and no change to any reading.

**Where:** the payment recorded against a sale, and the day close, which reads those tenders and the refunds to say
what the drawer should hold.

**What it does now that it is built:** `sale_payment` records one row per tender against a sale, `CASH` or `CARD`, with
the amount. A sale can be split across both. When the counter says how it was paid, the tenders must add up to the sale
exactly, and a sale that took more or less than it rang up is refused rather than recorded. A sale that does not say
how it was paid records no tender, which is what every sale made before this table existed looks like.

## 4. How a person is placed at a branch

**Decision:** a membership is the person's place in the pharmacy and a branch assignment is the branch they work at, so
one member can work at two branches without a second membership, and the roles they hold belong to the membership
rather than to the branch.

**Why:** a pharmacist who covers two branches is one employee with one set of roles, not two people. Putting roles on
the branch assignment would mean the same person holds different roles at different branches, with no single answer to
what this person is in this pharmacy, and the audit trail would name two employees where there is one.

**An invited member can be assigned before they accept.** Nothing in the specification makes an assignment wait for
activation, and a pharmacy setting up its staff wants the branches recorded while the invitation is out. The listing
carries the membership status, so an invited member on a branch reads as invited rather than as working there.

**What it does not do:** it enforces no permission. Section 4 of the specification leaves authentication and
authorization to the owner, so this records who works where and which roles they hold, and a later security
implementation reads it.

**Where:** `membership_branch`, the staff routes at a branch, and the audit entry each new assignment writes.

**An assignment ends rather than disappearing.** The row keeps the moment it ended, the staff list shows who works there
now, and the history is one flag away. A person who comes back has the same row with the end cleared, not a second row,
because the row answers one question: does this person work at this branch. The two events stay apart in the audit log,
which is where the sequence of periods belongs.

## What is not decided here

The owner's staged decisions D2 (offline invoice numbering), D3 (the medicine catalogue source) and D4 (subscription
payments) stay exactly as they are: open. Nothing in this repository depends on them yet, and none of the three
decisions above touches them.
