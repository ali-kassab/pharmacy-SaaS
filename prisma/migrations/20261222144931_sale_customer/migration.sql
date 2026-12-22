-- AlterTable
ALTER TABLE "sale" ADD COLUMN     "customer_id" UUID;

-- CreateIndex
CREATE INDEX "sale_tenant_id_customer_id_idx" ON "sale"("tenant_id", "customer_id");

-- AddForeignKey
ALTER TABLE "sale" ADD CONSTRAINT "sale_customer_id_tenant_id_fkey" FOREIGN KEY ("customer_id", "tenant_id") REFERENCES "customer"("id", "tenant_id") ON DELETE RESTRICT ON UPDATE CASCADE;
