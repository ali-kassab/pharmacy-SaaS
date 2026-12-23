-- CreateEnum
CREATE TYPE "PurchaseOrderStatus" AS ENUM ('DRAFT', 'ORDERED', 'PARTIALLY_RECEIVED', 'RECEIVED', 'CANCELLED');

-- CreateTable
CREATE TABLE "supplier" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "phone" TEXT,
    "email" TEXT,
    "note" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "supplier_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "purchase_order" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "supplier_id" UUID NOT NULL,
    "status" "PurchaseOrderStatus" NOT NULL DEFAULT 'DRAFT',
    "ordered_at" TIMESTAMPTZ(3),
    "expected_at" DATE,
    "note" TEXT,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "purchase_order_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "purchase_order_line" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "purchase_order_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "quantity" DECIMAL(14,3) NOT NULL,
    "unit_cost" DECIMAL(14,4) NOT NULL,
    "line_total" DECIMAL(14,2) NOT NULL,

    CONSTRAINT "purchase_order_line_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "supplier_tenant_id_name_idx" ON "supplier"("tenant_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_tenant_id_name_key" ON "supplier"("tenant_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_id_tenant_id_key" ON "supplier"("id", "tenant_id");

-- CreateIndex
CREATE INDEX "purchase_order_tenant_id_created_at_idx" ON "purchase_order"("tenant_id", "created_at");

-- CreateIndex
CREATE INDEX "purchase_order_branch_id_status_idx" ON "purchase_order"("branch_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "purchase_order_id_tenant_id_key" ON "purchase_order"("id", "tenant_id");

-- CreateIndex
CREATE INDEX "purchase_order_line_tenant_id_purchase_order_id_idx" ON "purchase_order_line"("tenant_id", "purchase_order_id");

-- AddForeignKey
ALTER TABLE "supplier" ADD CONSTRAINT "supplier_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "business_tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_order" ADD CONSTRAINT "purchase_order_branch_id_tenant_id_fkey" FOREIGN KEY ("branch_id", "tenant_id") REFERENCES "branch"("id", "tenant_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_order" ADD CONSTRAINT "purchase_order_supplier_id_tenant_id_fkey" FOREIGN KEY ("supplier_id", "tenant_id") REFERENCES "supplier"("id", "tenant_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_order_line" ADD CONSTRAINT "purchase_order_line_purchase_order_id_tenant_id_fkey" FOREIGN KEY ("purchase_order_id", "tenant_id") REFERENCES "purchase_order"("id", "tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_order_line" ADD CONSTRAINT "purchase_order_line_product_id_tenant_id_fkey" FOREIGN KEY ("product_id", "tenant_id") REFERENCES "product"("id", "tenant_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Tenant isolation for purchasing. A supplier and its orders belong to one business and are never
-- shared, even when two pharmacies buy from the same company.
ALTER TABLE "supplier" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "supplier"
  USING (tenant_id = app_current_tenant_id())
  WITH CHECK (tenant_id = app_current_tenant_id());

ALTER TABLE "purchase_order" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "purchase_order"
  USING (tenant_id = app_current_tenant_id())
  WITH CHECK (tenant_id = app_current_tenant_id());

ALTER TABLE "purchase_order_line" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "purchase_order_line"
  USING (tenant_id = app_current_tenant_id())
  WITH CHECK (tenant_id = app_current_tenant_id());

-- A purchase order is never deleted: a draft is cancelled and a sent order is corrected by a
-- reversing record, so the application role may insert, read and update but not remove.
-- Section 9's correction model.
REVOKE DELETE ON "purchase_order" FROM pharmacy_app;
REVOKE DELETE ON "purchase_order_line" FROM pharmacy_app;
