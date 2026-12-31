-- The shelf and a batch can never hold less than nothing. A count or a movement that would take either below zero is a
-- book that cannot exist, so the database refuses the row rather than storing it.
ALTER TABLE "stock_item" ADD CONSTRAINT "stock_item_quantity_not_negative" CHECK ("quantity" >= 0);
ALTER TABLE "stock_batch" ADD CONSTRAINT "stock_batch_quantity_not_negative" CHECK ("quantity" >= 0);
