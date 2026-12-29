-- CreateEnum
CREATE TYPE "PaymentMethod" AS ENUM ('CASH', 'CARD');

-- CreateTable
CREATE TABLE "sale_payment" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "sale_id" UUID NOT NULL,
    "method" "PaymentMethod" NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sale_payment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "sale_payment_tenant_id_sale_id_idx" ON "sale_payment"("tenant_id", "sale_id");

-- AddForeignKey
ALTER TABLE "sale_payment" ADD CONSTRAINT "sale_payment_sale_id_tenant_id_fkey" FOREIGN KEY ("sale_id", "tenant_id") REFERENCES "sale"("id", "tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- A payment of nothing, or of a negative amount, paid for nothing.
ALTER TABLE "sale_payment" ADD CONSTRAINT "sale_payment_amount_positive" CHECK ("amount" > 0);

-- Tenant isolation for payments, the same rule the sale they belong to carries.
ALTER TABLE "sale_payment" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "sale_payment"
  USING (tenant_id = app_current_tenant_id())
  WITH CHECK (tenant_id = app_current_tenant_id());

-- A payment is a money record: it is corrected by another record, not edited or deleted, so the application
-- role may insert and read but neither update nor remove.
REVOKE UPDATE, DELETE ON "sale_payment" FROM pharmacy_app;
