-- CreateTable
CREATE TABLE "stock_take" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "day" DATE NOT NULL,
    "note" VARCHAR(200),
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "stock_take_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_take_line" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "stock_take_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "system_quantity" DECIMAL(14,3) NOT NULL,
    "counted_quantity" DECIMAL(14,3) NOT NULL,
    "difference" DECIMAL(14,3) NOT NULL,

    CONSTRAINT "stock_take_line_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "stock_take_tenant_id_branch_id_day_idx" ON "stock_take"("tenant_id", "branch_id", "day");

-- CreateIndex
CREATE UNIQUE INDEX "stock_take_id_tenant_id_key" ON "stock_take"("id", "tenant_id");

-- CreateIndex
CREATE INDEX "stock_take_line_tenant_id_stock_take_id_idx" ON "stock_take_line"("tenant_id", "stock_take_id");

-- AddForeignKey
ALTER TABLE "stock_take" ADD CONSTRAINT "stock_take_branch_id_tenant_id_fkey" FOREIGN KEY ("branch_id", "tenant_id") REFERENCES "branch"("id", "tenant_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_take_line" ADD CONSTRAINT "stock_take_line_stock_take_id_tenant_id_fkey" FOREIGN KEY ("stock_take_id", "tenant_id") REFERENCES "stock_take"("id", "tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_take_line" ADD CONSTRAINT "stock_take_line_product_id_tenant_id_fkey" FOREIGN KEY ("product_id", "tenant_id") REFERENCES "product"("id", "tenant_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- A counted quantity cannot be negative: a shelf cannot hold less than nothing.
ALTER TABLE "stock_take_line" ADD CONSTRAINT "stock_take_line_counted_not_negative" CHECK ("counted_quantity" >= 0);

-- The difference is what was counted against what the books said, so the database refuses a row where it is not.
ALTER TABLE "stock_take_line" ADD CONSTRAINT "stock_take_line_difference_matches" CHECK ("difference" = "counted_quantity" - "system_quantity");

-- Tenant isolation for stocktakes and their lines.
ALTER TABLE "stock_take" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "stock_take"
  USING (tenant_id = app_current_tenant_id())
  WITH CHECK (tenant_id = app_current_tenant_id());

ALTER TABLE "stock_take_line" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "stock_take_line"
  USING (tenant_id = app_current_tenant_id())
  WITH CHECK (tenant_id = app_current_tenant_id());

-- A stocktake is the record of what a person counted, and a correction is another stocktake.
REVOKE UPDATE, DELETE ON "stock_take" FROM pharmacy_app;
REVOKE UPDATE, DELETE ON "stock_take_line" FROM pharmacy_app;
