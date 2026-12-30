-- CreateTable
CREATE TABLE "cash_count" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "day" DATE NOT NULL,
    "counted_amount" DECIMAL(14,2) NOT NULL,
    "expected_amount" DECIMAL(14,2) NOT NULL,
    "difference" DECIMAL(14,2) NOT NULL,
    "note" VARCHAR(200),
    "counted_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cash_count_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "cash_count_tenant_id_branch_id_day_idx" ON "cash_count"("tenant_id", "branch_id", "day");

-- AddForeignKey
ALTER TABLE "cash_count" ADD CONSTRAINT "cash_count_branch_id_tenant_id_fkey" FOREIGN KEY ("branch_id", "tenant_id") REFERENCES "branch"("id", "tenant_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- A count of nothing in the negative is not a count.
ALTER TABLE "cash_count" ADD CONSTRAINT "cash_count_counted_not_negative" CHECK ("counted_amount" >= 0);

-- The difference is the counted figure against the expected one, so the database refuses a row where it is not.
ALTER TABLE "cash_count" ADD CONSTRAINT "cash_count_difference_matches" CHECK ("difference" = "counted_amount" - "expected_amount");

-- Tenant isolation for counts, the same rule the branch they belong to carries.
ALTER TABLE "cash_count" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "cash_count"
  USING (tenant_id = app_current_tenant_id())
  WITH CHECK (tenant_id = app_current_tenant_id());

-- A count is a record of what a person saw: it is corrected by counting again, not by editing it.
REVOKE UPDATE, DELETE ON "cash_count" FROM pharmacy_app;
