-- CreateTable
CREATE TABLE "customer_credit" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "reason" VARCHAR(200) NOT NULL,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "customer_credit_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "customer_credit_tenant_id_customer_id_idx" ON "customer_credit"("tenant_id", "customer_id");

-- AddForeignKey
ALTER TABLE "customer_credit" ADD CONSTRAINT "customer_credit_customer_id_tenant_id_fkey" FOREIGN KEY ("customer_id", "tenant_id") REFERENCES "customer"("id", "tenant_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_credit" ADD CONSTRAINT "customer_credit_branch_id_tenant_id_fkey" FOREIGN KEY ("branch_id", "tenant_id") REFERENCES "branch"("id", "tenant_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- A credit of nothing, or of a negative amount, credits nothing.
ALTER TABLE "customer_credit" ADD CONSTRAINT "customer_credit_amount_positive" CHECK ("amount" > 0);

-- Tenant isolation for credits, the same rule the customer they belong to carries.
ALTER TABLE "customer_credit" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "customer_credit"
  USING (tenant_id = app_current_tenant_id())
  WITH CHECK (tenant_id = app_current_tenant_id());

-- A credit is a money record: it is corrected by another record, not edited or deleted.
REVOKE UPDATE, DELETE ON "customer_credit" FROM pharmacy_app;
