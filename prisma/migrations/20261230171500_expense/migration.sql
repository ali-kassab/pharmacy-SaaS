-- CreateTable
CREATE TABLE "expense" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "category" VARCHAR(40) NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "method" "PaymentMethod" NOT NULL,
    "spent_on" DATE NOT NULL,
    "note" VARCHAR(200),
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "expense_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "expense_tenant_id_branch_id_spent_on_idx" ON "expense"("tenant_id", "branch_id", "spent_on");

-- AddForeignKey
ALTER TABLE "expense" ADD CONSTRAINT "expense_branch_id_tenant_id_fkey" FOREIGN KEY ("branch_id", "tenant_id") REFERENCES "branch"("id", "tenant_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- An expense of nothing, or of a negative amount, is not an expense.
ALTER TABLE "expense" ADD CONSTRAINT "expense_amount_positive" CHECK ("amount" > 0);

-- Tenant isolation for expenses, the same rule the branch they belong to carries.
ALTER TABLE "expense" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "expense"
  USING (tenant_id = app_current_tenant_id())
  WITH CHECK (tenant_id = app_current_tenant_id());

-- An expense is a money record: it is corrected by another record, not edited or deleted.
REVOKE UPDATE, DELETE ON "expense" FROM pharmacy_app;
