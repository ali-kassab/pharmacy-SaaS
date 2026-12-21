-- CreateEnum
CREATE TYPE "StockMovementReason" AS ENUM ('RECEIPT', 'SALE', 'RETURN', 'ADJUSTMENT', 'TRANSFER_IN', 'TRANSFER_OUT', 'DAMAGE', 'EXPIRY');

-- CreateTable
CREATE TABLE "stock_item" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "quantity" DECIMAL(14,3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "stock_item_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_batch" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "batch_number" TEXT NOT NULL,
    "expiry_date" DATE,
    "quantity" DECIMAL(14,3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "stock_batch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_movement" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "batch_id" UUID,
    "quantity_delta" DECIMAL(14,3) NOT NULL,
    "reason" "StockMovementReason" NOT NULL,
    "reference_type" TEXT,
    "reference_id" TEXT,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "stock_movement_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "stock_item_branch_id_product_id_key" ON "stock_item"("branch_id", "product_id");

-- CreateIndex
CREATE UNIQUE INDEX "stock_batch_branch_id_product_id_batch_number_key" ON "stock_batch"("branch_id", "product_id", "batch_number");

-- CreateIndex
CREATE INDEX "stock_movement_tenant_id_created_at_idx" ON "stock_movement"("tenant_id", "created_at");

-- CreateIndex
CREATE INDEX "stock_movement_branch_id_product_id_created_at_idx" ON "stock_movement"("branch_id", "product_id", "created_at");

-- AddForeignKey
ALTER TABLE "stock_item" ADD CONSTRAINT "stock_item_branch_id_tenant_id_fkey" FOREIGN KEY ("branch_id", "tenant_id") REFERENCES "branch"("id", "tenant_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_item" ADD CONSTRAINT "stock_item_product_id_tenant_id_fkey" FOREIGN KEY ("product_id", "tenant_id") REFERENCES "product"("id", "tenant_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_batch" ADD CONSTRAINT "stock_batch_branch_id_tenant_id_fkey" FOREIGN KEY ("branch_id", "tenant_id") REFERENCES "branch"("id", "tenant_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_batch" ADD CONSTRAINT "stock_batch_product_id_tenant_id_fkey" FOREIGN KEY ("product_id", "tenant_id") REFERENCES "product"("id", "tenant_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_movement" ADD CONSTRAINT "stock_movement_branch_id_tenant_id_fkey" FOREIGN KEY ("branch_id", "tenant_id") REFERENCES "branch"("id", "tenant_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_movement" ADD CONSTRAINT "stock_movement_product_id_tenant_id_fkey" FOREIGN KEY ("product_id", "tenant_id") REFERENCES "product"("id", "tenant_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_movement" ADD CONSTRAINT "stock_movement_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "stock_batch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Tenant isolation for the stock tables. Branch filtering inside a tenant is the application's
-- job (section 4 layers both: RLS for tenants, application scoping for branches).
ALTER TABLE "stock_item" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "stock_item"
  USING (tenant_id = app_current_tenant_id())
  WITH CHECK (tenant_id = app_current_tenant_id());

ALTER TABLE "stock_batch" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "stock_batch"
  USING (tenant_id = app_current_tenant_id())
  WITH CHECK (tenant_id = app_current_tenant_id());

ALTER TABLE "stock_movement" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "stock_movement"
  USING (tenant_id = app_current_tenant_id())
  WITH CHECK (tenant_id = app_current_tenant_id());

-- Movements are append-only: a quantity change is a new row, never an edit, so stock history
-- cannot be rewritten by a service bug. The application role may insert and read only.
REVOKE UPDATE, DELETE ON "stock_movement" FROM pharmacy_app;
