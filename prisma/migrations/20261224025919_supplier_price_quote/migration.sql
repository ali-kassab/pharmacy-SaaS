-- CreateTable
CREATE TABLE "supplier_price_quote" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "supplier_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "unit_cost" DECIMAL(14,4) NOT NULL,
    "quoted_on" DATE NOT NULL,
    "valid_until" DATE,
    "note" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "supplier_price_quote_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "supplier_price_quote_tenant_id_product_id_quoted_on_idx" ON "supplier_price_quote"("tenant_id", "product_id", "quoted_on");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_price_quote_supplier_id_product_id_quoted_on_key" ON "supplier_price_quote"("supplier_id", "product_id", "quoted_on");

-- AddForeignKey
ALTER TABLE "supplier_price_quote" ADD CONSTRAINT "supplier_price_quote_supplier_id_tenant_id_fkey" FOREIGN KEY ("supplier_id", "tenant_id") REFERENCES "supplier"("id", "tenant_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_price_quote" ADD CONSTRAINT "supplier_price_quote_product_id_tenant_id_fkey" FOREIGN KEY ("product_id", "tenant_id") REFERENCES "product"("id", "tenant_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Tenant isolation for supplier prices. One pharmacy's supplier terms are its own: the same company may
-- quote another pharmacy differently, and neither may see the other's quotes.
ALTER TABLE "supplier_price_quote" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "supplier_price_quote"
  USING (tenant_id = app_current_tenant_id())
  WITH CHECK (tenant_id = app_current_tenant_id());

-- Unlike a purchase order, a quote may be removed: recording one commits nothing, so a quote entered
-- against the wrong product is a mistake to delete rather than a record to reverse. No grant is revoked.
