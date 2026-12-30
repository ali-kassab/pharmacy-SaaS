import { BadRequestException } from '@nestjs/common';

/**
 * Store credit given to a customer, usually because a return could not be matched to a sale.
 *
 * The amount is what the pharmacist decided, not what a sale line says, because there is no sale line: this is the
 * case where the receipt is gone. That is why the reason is required and why the amount is the only money on the body.
 */
export interface CreateCreditInput {
  branchId: string;
  amount: string;
  reason: string;
}

const UUID_PATTERN =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const MONEY_PATTERN = /^\d{1,12}(\.\d{1,2})?$/;
const MIN_REASON = 3;
const MAX_REASON = 200;

function asRecord(input: unknown): Record<string, unknown> {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new BadRequestException(['body must be an object']);
  }
  return input as Record<string, unknown>;
}

export function parseCreateCredit(input: unknown): CreateCreditInput {
  const body = asRecord(input);
  const problems: string[] = [];

  const branchId = typeof body.branchId === 'string' ? body.branchId.trim() : '';
  if (branchId === '') {
    problems.push('branchId is required');
  } else if (!UUID_PATTERN.test(branchId)) {
    problems.push('branchId must be a UUID');
  }

  const amount = typeof body.amount === 'string' ? body.amount.trim() : '';
  if (amount === '') {
    problems.push('amount is required');
  } else if (!MONEY_PATTERN.test(amount) || Number(amount) <= 0) {
    problems.push('amount must be a positive amount with at most two decimal places');
  }

  const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
  if (reason.length < MIN_REASON) {
    problems.push(`reason is required and must be at least ${MIN_REASON} characters`);
  } else if (reason.length > MAX_REASON) {
    problems.push(`reason must be at most ${MAX_REASON} characters`);
  }

  if (problems.length > 0) {
    throw new BadRequestException(problems);
  }

  return { branchId, amount, reason };
}
