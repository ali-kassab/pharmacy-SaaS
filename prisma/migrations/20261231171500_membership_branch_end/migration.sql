-- An assignment ends rather than disappearing: the record of who worked at a branch survives the person leaving it.
ALTER TABLE "membership_branch" ADD COLUMN "ended_at" TIMESTAMPTZ(3);

-- The staff list reads one branch's current assignments, and the primary key leads with the membership, so the
-- branch needs its own index.
CREATE INDEX "membership_branch_tenant_id_branch_id_ended_at_idx" ON "membership_branch"("tenant_id", "branch_id", "ended_at");
