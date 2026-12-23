-- A draft purchase order is a working document, so its lines may still change: the buyer fixes a
-- quantity or drops a product before the order goes to the supplier. An order that has been sent is a
-- record of what was promised, so its lines stay fixed.
--
-- The purchasing migration revoked DELETE on the lines outright, which is stricter than the
-- correction model requires and made a draft impossible to correct. This migration replaces that
-- blanket rule with one the database can enforce on its own: the application role may delete or
-- update a line only while its parent order is still a draft. Deleting the order itself stays
-- impossible, because no grant is added for it.
GRANT DELETE ON "purchase_order_line" TO pharmacy_app;

-- The single tenant policy covered every command, and policies of the same command combine with OR,
-- so a narrower DELETE rule would have been widened by it. The policy is therefore split per command.
DROP POLICY tenant_isolation ON "purchase_order_line";

CREATE POLICY tenant_isolation_select ON "purchase_order_line"
  FOR SELECT USING (tenant_id = app_current_tenant_id());

CREATE POLICY tenant_isolation_insert ON "purchase_order_line"
  FOR INSERT WITH CHECK (tenant_id = app_current_tenant_id());

CREATE POLICY tenant_isolation_update ON "purchase_order_line"
  FOR UPDATE
  USING (
    tenant_id = app_current_tenant_id()
    AND EXISTS (
      SELECT 1 FROM "purchase_order" o
      WHERE o.id = "purchase_order_line"."purchase_order_id" AND o.status = 'DRAFT'
    )
  )
  WITH CHECK (
    tenant_id = app_current_tenant_id()
    AND EXISTS (
      SELECT 1 FROM "purchase_order" o
      WHERE o.id = "purchase_order_line"."purchase_order_id" AND o.status = 'DRAFT'
    )
  );

CREATE POLICY tenant_isolation_delete ON "purchase_order_line"
  FOR DELETE USING (
    tenant_id = app_current_tenant_id()
    AND EXISTS (
      SELECT 1 FROM "purchase_order" o
      WHERE o.id = "purchase_order_line"."purchase_order_id" AND o.status = 'DRAFT'
    )
  );
