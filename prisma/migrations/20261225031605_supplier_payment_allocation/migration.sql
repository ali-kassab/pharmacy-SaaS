-- CreateTable
CREATE TABLE "supplier_payment_allocation" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "payment_id" UUID NOT NULL,
    "purchase_invoice_id" UUID NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "supplier_payment_allocation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "supplier_payment_allocation_tenant_id_payment_id_idx" ON "supplier_payment_allocation"("tenant_id", "payment_id");

-- CreateIndex
CREATE INDEX "supplier_payment_allocation_tenant_id_purchase_invoice_id_idx" ON "supplier_payment_allocation"("tenant_id", "purchase_invoice_id");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_payment_allocation_id_tenant_id_key" ON "supplier_payment_allocation"("id", "tenant_id");

-- AddForeignKey
ALTER TABLE "supplier_payment_allocation" ADD CONSTRAINT "supplier_payment_allocation_payment_id_tenant_id_fkey" FOREIGN KEY ("payment_id", "tenant_id") REFERENCES "supplier_payment"("id", "tenant_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_payment_allocation" ADD CONSTRAINT "supplier_payment_allocation_purchase_invoice_id_tenant_id_fkey" FOREIGN KEY ("purchase_invoice_id", "tenant_id") REFERENCES "purchase_invoice"("id", "tenant_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- An allocation of nothing, or of a negative amount, settles nothing.
ALTER TABLE "supplier_payment_allocation" ADD CONSTRAINT "supplier_payment_allocation_amount_positive" CHECK ("amount" > 0);

-- Every payment recorded before this table existed settled at most one invoice through its own column. That was
-- the only allocation it could have had, so it becomes one, keeping the record readable the same way afterwards.
INSERT INTO "supplier_payment_allocation" ("id", "tenant_id", "payment_id", "purchase_invoice_id", "amount", "created_by", "created_at")
SELECT gen_random_uuid(), p."tenant_id", p."id", p."purchase_invoice_id", p."amount", p."created_by", p."created_at"
FROM "supplier_payment" p
WHERE p."purchase_invoice_id" IS NOT NULL;

-- Tenant isolation for allocations, the same rule the payment and the invoice they join carry.
ALTER TABLE "supplier_payment_allocation" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "supplier_payment_allocation"
  USING (tenant_id = app_current_tenant_id())
  WITH CHECK (tenant_id = app_current_tenant_id());

-- An allocation is a money record: it is corrected by another allocation, not edited or deleted, so the
-- application role may insert and read but neither update nor remove.
REVOKE UPDATE, DELETE ON "supplier_payment_allocation" FROM pharmacy_app;
