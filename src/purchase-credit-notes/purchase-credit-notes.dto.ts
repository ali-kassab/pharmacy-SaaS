import { BadRequestException } from '@nestjs/common';

/**
 * A credit note request: what the supplier credited, against which invoice, on what day, and why.
 *
 * The reason is required. A correction without a reason is a correction nobody can audit six months later.
 */
export interface CreateCreditNoteInput {
  supplierId: string;
  purchaseInvoiceId: string;
  creditNumber: string;
  issuedOn: Date;
  amount: string;
  reason: string;
}

const MONEY_PATTERN = /^\d{1,12}(\.\d{1,2})?$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const UUID_PATTERN =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const NUMBER_MAX = 60;
const REASON_MAX = 200;

function asRecord(input: unknown): Record<string, unknown> {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new BadRequestException(['body must be an object']);
  }
  return input as Record<string, unknown>;
}

function readUuid(value: unknown, field: string, problems: string[]): string | undefined {
  const text = typeof value === 'string' ? value.trim() : '';
  if (text === '') {
    problems.push(`${field} is required`);
    return undefined;
  }
  if (!UUID_PATTERN.test(text)) {
    problems.push(`${field} must be a UUID`);
    return undefined;
  }
  return text;
}

function readPlainDate(value: unknown, field: string, problems: string[]): Date | undefined {
  const text = typeof value === 'string' ? value.trim() : '';
  if (text === '') {
    problems.push(`${field} is required`);
    return undefined;
  }
  if (!DATE_PATTERN.test(text)) {
    problems.push(`${field} must be a date like 2026-12-25`);
    return undefined;
  }
  const parsed = new Date(`${text}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== text) {
    problems.push(`${field} must be a real date`);
    return undefined;
  }
  return parsed;
}

function readText(
  value: unknown,
  field: string,
  max: number,
  problems: string[],
): string | undefined {
  const text = typeof value === 'string' ? value.trim() : '';
  if (text === '') {
    problems.push(`${field} is required`);
    return undefined;
  }
  if (text.length > max) {
    problems.push(`${field} must be at most ${max} characters`);
    return undefined;
  }
  return text;
}

export function parseCreateCreditNote(input: unknown): CreateCreditNoteInput {
  const body = asRecord(input);
  const problems: string[] = [];

  const supplierId = readUuid(body.supplierId, 'supplierId', problems);
  const purchaseInvoiceId = readUuid(body.purchaseInvoiceId, 'purchaseInvoiceId', problems);
  const creditNumber = readText(body.creditNumber, 'creditNumber', NUMBER_MAX, problems);
  const issuedOn = readPlainDate(body.issuedOn, 'issuedOn', problems);
  const reason = readText(body.reason, 'reason', REASON_MAX, problems);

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

  return {
    supplierId: supplierId as string,
    purchaseInvoiceId: purchaseInvoiceId as string,
    creditNumber: creditNumber as string,
    issuedOn: issuedOn as Date,
    amount: amount as string,
    reason: reason as string,
  };
}
