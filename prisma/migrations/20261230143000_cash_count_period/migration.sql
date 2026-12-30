-- AlterTable: a count covers a window, not only a day, so a pharmacy that changes tills mid-day can count each shift.
ALTER TABLE "cash_count" ADD COLUMN "period_start" TIMESTAMPTZ(3);
ALTER TABLE "cash_count" ADD COLUMN "period_end" TIMESTAMPTZ(3);

-- Counts recorded before this column existed were day counts, so their window is the day they name. The stored day is a
-- calendar date, so this backfill reads it as UTC midnight; the offset only matters for rows that predate the column.
UPDATE "cash_count" SET "period_start" = "day"::timestamptz, "period_end" = ("day" + 1)::timestamptz;

ALTER TABLE "cash_count" ALTER COLUMN "period_start" SET NOT NULL;
ALTER TABLE "cash_count" ALTER COLUMN "period_end" SET NOT NULL;

-- A window that ends before it starts counts nothing.
ALTER TABLE "cash_count" ADD CONSTRAINT "cash_count_period_ordered" CHECK ("period_end" > "period_start");
