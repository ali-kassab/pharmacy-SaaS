import { BadRequestException } from '@nestjs/common';

/**
 * An allocation request: which invoice a payment settled, and for how much.
 *
 * There is no date and no method here. The day the money moved belongs to the payment, and an allocation records
 * only what that money settled, so the two facts keep their own lifetimes.
 */
export interface CreatePaymentAllocationInput {
  purchaseInvoiceId: string;
  amount: string;
}

const MONEY_PATTERN = /^\d{1,12}(\.\d{1,2})?$/;
const UUID_PATTERN =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

function asRecord(input: unknown): Record<string, unknown> {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new BadRequestException(['body must be an object']);
  }
  return input as Record<string, unknown>;
}

export function parseCreatePaymentAllocation(input: unknown): CreatePaymentAllocationInput {
  const body = asRecord(input);
  const problems: string[] = [];

  const invoiceText =
    typeof body.purchaseInvoiceId === 'string' ? body.purchaseInvoiceId.trim() : '';
  if (invoiceText === '') {
    problems.push('purchaseInvoiceId is required');
  } else if (!UUID_PATTERN.test(invoiceText)) {
    problems.push('purchaseInvoiceId must be a UUID');
  }

  const rawAmount = typeof body.amount === 'string' ? body.amount.trim() : '';
  let amount: string | undefined;
  if (rawAmount === '') {
    problems.push('amount is required');
  } else if (!MONEY_PATTERN.test(rawAmount)) {
    problems.push('amount must be an amount with at most two decimals');
  } else if (Number(rawAmount) <= 0) {
    problems.push('amount must be greater than zero');
  } else {
    amount = rawAmount;
  }

  if (problems.length > 0) {
    throw new BadRequestException(problems);
  }

  return { purchaseInvoiceId: invoiceText, amount: amount as string };
}
