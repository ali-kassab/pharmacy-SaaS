-- A stocktake line may count one batch rather than the product's whole shelf.
ALTER TABLE "stock_take_line" ADD COLUMN "batch_id" UUID;

-- Composite key target, so the foreign key below cannot cross tenants.
CREATE UNIQUE INDEX "stock_batch_id_tenant_id_key" ON "stock_batch"("id", "tenant_id");

ALTER TABLE "stock_take_line" ADD CONSTRAINT "stock_take_line_batch_id_tenant_id_fkey" FOREIGN KEY ("batch_id", "tenant_id") REFERENCES "stock_batch"("id", "tenant_id") ON DELETE RESTRICT ON UPDATE CASCADE;
