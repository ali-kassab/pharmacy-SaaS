-- CreateTable
CREATE TABLE "medicine_category" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "medicine_category_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "medicine" (
    "id" UUID NOT NULL,
    "brand_name" TEXT NOT NULL,
    "active_ingredient" TEXT NOT NULL,
    "manufacturer" TEXT NOT NULL,
    "strength" TEXT NOT NULL,
    "dosage_form" TEXT NOT NULL,
    "barcode" TEXT,
    "category_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "medicine_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "medicine_category_name_key" ON "medicine_category"("name");

-- CreateIndex
CREATE UNIQUE INDEX "medicine_barcode_key" ON "medicine"("barcode");

-- CreateIndex
CREATE INDEX "medicine_brand_name_idx" ON "medicine"("brand_name");

-- CreateIndex
CREATE INDEX "medicine_active_ingredient_idx" ON "medicine"("active_ingredient");

-- AddForeignKey
ALTER TABLE "medicine" ADD CONSTRAINT "medicine_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "medicine_category"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Global reference data: no tenant_id and no Row-Level Security on purpose. Section 4 makes the
-- central medicine catalogue platform-wide, so every tenant reads the same rows and there is
-- nothing to isolate. Tenant-specific products, prices and stock come later and are tenant-scoped.
