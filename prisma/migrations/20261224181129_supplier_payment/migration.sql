-- CreateTable
CREATE TABLE "supplier_payment" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "supplier_id" UUID NOT NULL,
    "purchase_invoice_id" UUID,
    "amount" DECIMAL(14,2) NOT NULL,
    "paid_on" DATE NOT NULL,
    "method" TEXT NOT NULL,
    "reference" TEXT,
    "note" TEXT,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "supplier_payment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "supplier_payment_tenant_id_supplier_id_paid_on_idx" ON "supplier_payment"("tenant_id", "supplier_id", "paid_on");

-- CreateIndex
CREATE INDEX "supplier_payment_tenant_id_paid_on_idx" ON "supplier_payment"("tenant_id", "paid_on");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_payment_id_tenant_id_key" ON "supplier_payment"("id", "tenant_id");

-- AddForeignKey
ALTER TABLE "supplier_payment" ADD CONSTRAINT "supplier_payment_supplier_id_tenant_id_fkey" FOREIGN KEY ("supplier_id", "tenant_id") REFERENCES "supplier"("id", "tenant_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_payment" ADD CONSTRAINT "supplier_payment_purchase_invoice_id_tenant_id_fkey" FOREIGN KEY ("purchase_invoice_id", "tenant_id") REFERENCES "purchase_invoice"("id", "tenant_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- A payment of nothing, or of a negative amount, is not a payment. The rule sits in the database so no code
-- path can write one.
ALTER TABLE "supplier_payment" ADD CONSTRAINT "supplier_payment_amount_positive" CHECK ("amount" > 0);

-- Tenant isolation for supplier payments. What one pharmacy paid a supplier is its own business, and the same
-- company may be paid by two pharmacies on the same day.
ALTER TABLE "supplier_payment" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "supplier_payment"
  USING (tenant_id = app_current_tenant_id())
  WITH CHECK (tenant_id = app_current_tenant_id());

-- A payment is a money record: it is corrected by another record, not deleted, so the application role may
-- insert, read and update but not remove. Section 9's correction model, the same rule sales and invoices carry.
REVOKE DELETE ON "supplier_payment" FROM pharmacy_app;
