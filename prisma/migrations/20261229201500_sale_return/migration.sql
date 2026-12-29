-- CreateEnum
CREATE TYPE "RefundMethod" AS ENUM ('CASH', 'CARD', 'STORE_CREDIT');

-- CreateTable
CREATE TABLE "sale_return" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "sale_id" UUID NOT NULL,
    "refund_method" "RefundMethod" NOT NULL,
    "refund_amount" DECIMAL(14,2) NOT NULL,
    "reason" VARCHAR(200) NOT NULL,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sale_return_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sale_return_line" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "return_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "quantity" DECIMAL(14,3) NOT NULL,
    "unit_price" DECIMAL(14,4) NOT NULL,
    "discount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "line_total" DECIMAL(14,2) NOT NULL,

    CONSTRAINT "sale_return_line_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "sale_return_tenant_id_sale_id_idx" ON "sale_return"("tenant_id", "sale_id");

-- CreateIndex
CREATE INDEX "sale_return_tenant_id_created_at_idx" ON "sale_return"("tenant_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "sale_return_id_tenant_id_key" ON "sale_return"("id", "tenant_id");

-- CreateIndex
CREATE INDEX "sale_return_line_tenant_id_return_id_idx" ON "sale_return_line"("tenant_id", "return_id");

-- AddForeignKey
ALTER TABLE "sale_return" ADD CONSTRAINT "sale_return_sale_id_tenant_id_fkey" FOREIGN KEY ("sale_id", "tenant_id") REFERENCES "sale"("id", "tenant_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sale_return_line" ADD CONSTRAINT "sale_return_line_return_id_tenant_id_fkey" FOREIGN KEY ("return_id", "tenant_id") REFERENCES "sale_return"("id", "tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sale_return_line" ADD CONSTRAINT "sale_return_line_product_id_tenant_id_fkey" FOREIGN KEY ("product_id", "tenant_id") REFERENCES "product"("id", "tenant_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- A return of nothing, or of a negative quantity, returns nothing.
ALTER TABLE "sale_return_line" ADD CONSTRAINT "sale_return_line_quantity_positive" CHECK ("quantity" > 0);
ALTER TABLE "sale_return" ADD CONSTRAINT "sale_return_refund_not_negative" CHECK ("refund_amount" >= 0);

-- Tenant isolation for returns and their lines, the same rule the sale they reference carries.
ALTER TABLE "sale_return" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "sale_return"
  USING (tenant_id = app_current_tenant_id())
  WITH CHECK (tenant_id = app_current_tenant_id());

ALTER TABLE "sale_return_line" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "sale_return_line"
  USING (tenant_id = app_current_tenant_id())
  WITH CHECK (tenant_id = app_current_tenant_id());

-- A return is a money record: it is corrected by another record, not edited or deleted.
REVOKE UPDATE, DELETE ON "sale_return" FROM pharmacy_app;
REVOKE UPDATE, DELETE ON "sale_return_line" FROM pharmacy_app;
