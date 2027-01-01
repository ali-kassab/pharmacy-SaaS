/**
 * Every action the audit log can hold, and what it means.
 *
 * The list is the vocabulary of the log. `AuditEntry.action` is typed from it, so a service that writes an action not
 * named here does not compile: the catalogue cannot drift behind the code that writes it, which is the fault that makes
 * an audit log unreadable a year later.
 *
 * The wording is for a person reading a screen, not for a machine: the action key stays stable, the description may be
 * reworded.
 */
export const AUDIT_ACTIONS = [
  'branch.created',
  'branch.updated',
  'cash_count.recorded',
  'customer.created',
  'customer.updated',
  'customer.credited',
  'expense.recorded',
  'member.role.grant',
  'member.role.revoke',
  'product.created',
  'product.updated',
  'purchase_credit_note.created',
  'purchase_invoice.created',
  'purchase_order.cancelled',
  'purchase_order.created',
  'purchase_order.lines_changed',
  'purchase_order.sent',
  'role.create',
  'sale.created',
  'sale.payment_recorded',
  'sale.returned',
  'sale.voided',
  'staff.assign',
  'staff.end',
  'supplier.created',
  'supplier.updated',
  'supplier_payment.allocated',
  'supplier_payment.created',
  'supplier_price_quote.created',
  'supplier_price_quote.removed',
  'supplier_price_quote.updated',
] as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[number];

/** What each action means, in the words a screen shows. */
export const AUDIT_ACTION_DESCRIPTIONS: Record<AuditAction, string> = {
  'branch.created': 'A branch was opened',
  'branch.updated': 'A branch was changed',
  'cash_count.recorded': 'The drawer was counted',
  'customer.created': 'A customer was added',
  'customer.updated': 'A customer was changed',
  'customer.credited': 'A customer was given store credit',
  'expense.recorded': 'Money was paid out of the branch',
  'member.role.grant': 'A member was given a role',
  'member.role.revoke': 'A role was taken from a member',
  'product.created': 'A product was added',
  'product.updated': 'A product was changed',
  'purchase_credit_note.created': 'A credit note was recorded against a supplier',
  'purchase_invoice.created': 'A supplier invoice was recorded',
  'purchase_order.cancelled': 'A purchase order was cancelled',
  'purchase_order.created': 'A purchase order was raised',
  'purchase_order.lines_changed': 'The lines of a draft purchase order were changed',
  'purchase_order.sent': 'A purchase order was sent to the supplier',
  'role.create': 'A role was created',
  'sale.created': 'A sale was made at the counter',
  'sale.payment_recorded': 'How a sale was paid was recorded after the fact',
  'sale.returned': 'A customer returned goods',
  'sale.voided': 'A sale was voided at the counter',
  'staff.assign': 'A member was put on a branch',
  'staff.end': "A member's work at a branch ended",
  'supplier.created': 'A supplier was added',
  'supplier.updated': 'A supplier was changed',
  'supplier_payment.allocated': 'A supplier payment was allocated to an invoice',
  'supplier_payment.created': 'A payment was made to a supplier',
  'supplier_price_quote.created': "A supplier's price for a product was recorded",
  'supplier_price_quote.removed': "A supplier's price for a product was removed",
  'supplier_price_quote.updated': "A supplier's price for a product was changed",
};

export interface AuditActionView {
  action: AuditAction;
  description: string;
}

/** The catalogue as a screen reads it: every action, with its words, in a stable order. */
export function auditActionCatalogue(): AuditActionView[] {
  return AUDIT_ACTIONS.map((action) => ({
    action,
    description: AUDIT_ACTION_DESCRIPTIONS[action],
  }));
}
