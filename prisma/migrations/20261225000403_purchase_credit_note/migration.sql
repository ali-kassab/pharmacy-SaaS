-- CreateTable
CREATE TABLE "purchase_credit_note" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "supplier_id" UUID NOT NULL,
    "purchase_invoice_id" UUID NOT NULL,
    "credit_number" TEXT NOT NULL,
    "issued_on" DATE NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "reason" TEXT NOT NULL,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "purchase_credit_note_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "purchase_credit_note_tenant_id_purchase_invoice_id_issued_o_idx" ON "purchase_credit_note"("tenant_id", "purchase_invoice_id", "issued_on");

-- CreateIndex
CREATE INDEX "purchase_credit_note_tenant_id_issued_on_idx" ON "purchase_credit_note"("tenant_id", "issued_on");

-- CreateIndex
CREATE UNIQUE INDEX "purchase_credit_note_supplier_id_credit_number_key" ON "purchase_credit_note"("supplier_id", "credit_number");

-- CreateIndex
CREATE UNIQUE INDEX "purchase_credit_note_id_tenant_id_key" ON "purchase_credit_note"("id", "tenant_id");

-- AddForeignKey
ALTER TABLE "purchase_credit_note" ADD CONSTRAINT "purchase_credit_note_supplier_id_tenant_id_fkey" FOREIGN KEY ("supplier_id", "tenant_id") REFERENCES "supplier"("id", "tenant_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_credit_note" ADD CONSTRAINT "purchase_credit_note_purchase_invoice_id_tenant_id_fkey" FOREIGN KEY ("purchase_invoice_id", "tenant_id") REFERENCES "purchase_invoice"("id", "tenant_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- A credit note of nothing, or of a negative amount, corrects nothing.
ALTER TABLE "purchase_credit_note" ADD CONSTRAINT "purchase_credit_note_amount_positive" CHECK ("amount" > 0);

-- Tenant isolation for credit notes, the same rule the invoice they correct carries.
ALTER TABLE "purchase_credit_note" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "purchase_credit_note"
  USING (tenant_id = app_current_tenant_id())
  WITH CHECK (tenant_id = app_current_tenant_id());

-- A credit note is a money record: it is itself corrected by another record, not edited or deleted, so the
-- application role may insert and read but neither update nor remove. Section 9's correction model.
REVOKE UPDATE, DELETE ON "purchase_credit_note" FROM pharmacy_app;
