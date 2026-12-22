-- CreateTable
CREATE TABLE "customer" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "email" TEXT,
    "note" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "customer_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "customer_tenant_id_name_idx" ON "customer"("tenant_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "customer_tenant_id_phone_key" ON "customer"("tenant_id", "phone");

-- CreateIndex
CREATE UNIQUE INDEX "customer_id_tenant_id_key" ON "customer"("id", "tenant_id");

-- AddForeignKey
ALTER TABLE "customer" ADD CONSTRAINT "customer_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "business_tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Tenant isolation for customers. A customer belongs to one business and is never shared.
ALTER TABLE "customer" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "customer"
  USING (tenant_id = app_current_tenant_id())
  WITH CHECK (tenant_id = app_current_tenant_id());
