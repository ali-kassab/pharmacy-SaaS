-- CreateEnum
CREATE TYPE "SaleStatus" AS ENUM ('COMPLETED', 'VOIDED');

-- CreateTable
CREATE TABLE "sale" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "status" "SaleStatus" NOT NULL DEFAULT 'COMPLETED',
    "subtotal" DECIMAL(14,2) NOT NULL,
    "discount_total" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "total" DECIMAL(14,2) NOT NULL,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sale_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sale_line" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "sale_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "quantity" DECIMAL(14,3) NOT NULL,
    "unit_price" DECIMAL(14,4) NOT NULL,
    "discount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "line_total" DECIMAL(14,2) NOT NULL,

    CONSTRAINT "sale_line_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "sale_tenant_id_created_at_idx" ON "sale"("tenant_id", "created_at");

-- CreateIndex
CREATE INDEX "sale_branch_id_created_at_idx" ON "sale"("branch_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "sale_id_tenant_id_key" ON "sale"("id", "tenant_id");

-- CreateIndex
CREATE INDEX "sale_line_tenant_id_sale_id_idx" ON "sale_line"("tenant_id", "sale_id");

-- AddForeignKey
ALTER TABLE "sale" ADD CONSTRAINT "sale_branch_id_tenant_id_fkey" FOREIGN KEY ("branch_id", "tenant_id") REFERENCES "branch"("id", "tenant_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sale_line" ADD CONSTRAINT "sale_line_sale_id_tenant_id_fkey" FOREIGN KEY ("sale_id", "tenant_id") REFERENCES "sale"("id", "tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sale_line" ADD CONSTRAINT "sale_line_product_id_tenant_id_fkey" FOREIGN KEY ("product_id", "tenant_id") REFERENCES "product"("id", "tenant_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Tenant isolation for sales and their lines.
ALTER TABLE "sale" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "sale"
  USING (tenant_id = app_current_tenant_id())
  WITH CHECK (tenant_id = app_current_tenant_id());

ALTER TABLE "sale_line" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "sale_line"
  USING (tenant_id = app_current_tenant_id())
  WITH CHECK (tenant_id = app_current_tenant_id());

-- A sale is never deleted: a mistake is voided with a status change and a reversing record, so the
-- application role may insert and read but not remove. Section 9's correction model.
REVOKE DELETE ON "sale" FROM pharmacy_app;
REVOKE DELETE ON "sale_line" FROM pharmacy_app;
