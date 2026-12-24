-- CreateTable
CREATE TABLE "purchase_invoice" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "supplier_id" UUID NOT NULL,
    "purchase_order_id" UUID,
    "invoice_number" TEXT NOT NULL,
    "invoice_date" DATE NOT NULL,
    "due_date" DATE,
    "subtotal" DECIMAL(14,2) NOT NULL,
    "discount_total" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "tax_total" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "total" DECIMAL(14,2) NOT NULL,
    "note" TEXT,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "purchase_invoice_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "purchase_invoice_line" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "purchase_invoice_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "quantity" DECIMAL(14,3) NOT NULL,
    "unit_cost" DECIMAL(14,4) NOT NULL,
    "line_total" DECIMAL(14,2) NOT NULL,

    CONSTRAINT "purchase_invoice_line_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "purchase_invoice_tenant_id_invoice_date_idx" ON "purchase_invoice"("tenant_id", "invoice_date");

-- CreateIndex
CREATE INDEX "purchase_invoice_tenant_id_supplier_id_invoice_date_idx" ON "purchase_invoice"("tenant_id", "supplier_id", "invoice_date");

-- CreateIndex
CREATE UNIQUE INDEX "purchase_invoice_supplier_id_invoice_number_key" ON "purchase_invoice"("supplier_id", "invoice_number");

-- CreateIndex
CREATE UNIQUE INDEX "purchase_invoice_id_tenant_id_key" ON "purchase_invoice"("id", "tenant_id");

-- CreateIndex
CREATE INDEX "purchase_invoice_line_tenant_id_purchase_invoice_id_idx" ON "purchase_invoice_line"("tenant_id", "purchase_invoice_id");

-- CreateIndex
CREATE UNIQUE INDEX "purchase_invoice_line_id_tenant_id_key" ON "purchase_invoice_line"("id", "tenant_id");

-- AddForeignKey
ALTER TABLE "purchase_invoice" ADD CONSTRAINT "purchase_invoice_branch_id_tenant_id_fkey" FOREIGN KEY ("branch_id", "tenant_id") REFERENCES "branch"("id", "tenant_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_invoice" ADD CONSTRAINT "purchase_invoice_supplier_id_tenant_id_fkey" FOREIGN KEY ("supplier_id", "tenant_id") REFERENCES "supplier"("id", "tenant_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_invoice" ADD CONSTRAINT "purchase_invoice_purchase_order_id_tenant_id_fkey" FOREIGN KEY ("purchase_order_id", "tenant_id") REFERENCES "purchase_order"("id", "tenant_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_invoice_line" ADD CONSTRAINT "purchase_invoice_line_purchase_invoice_id_tenant_id_fkey" FOREIGN KEY ("purchase_invoice_id", "tenant_id") REFERENCES "purchase_invoice"("id", "tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_invoice_line" ADD CONSTRAINT "purchase_invoice_line_product_id_tenant_id_fkey" FOREIGN KEY ("product_id", "tenant_id") REFERENCES "product"("id", "tenant_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Tenant isolation for the supplier's invoices. What one pharmacy owes on another company's invoice is nobody
-- else's business, and the same supplier number may exist in two pharmacies.
ALTER TABLE "purchase_invoice" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "purchase_invoice"
  USING (tenant_id = app_current_tenant_id())
  WITH CHECK (tenant_id = app_current_tenant_id());

ALTER TABLE "purchase_invoice_line" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "purchase_invoice_line"
  USING (tenant_id = app_current_tenant_id())
  WITH CHECK (tenant_id = app_current_tenant_id());

-- An invoice is a money record: it is corrected by a credit note, not deleted, so the application role may
-- insert, read and update but not remove. Section 9's correction model, the same rule sales and purchase
-- orders carry.
REVOKE DELETE ON "purchase_invoice" FROM pharmacy_app;
REVOKE DELETE ON "purchase_invoice_line" FROM pharmacy_app;
