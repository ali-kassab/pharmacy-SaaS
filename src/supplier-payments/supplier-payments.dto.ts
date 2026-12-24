import { BadRequestException } from '@nestjs/common';

/**
 * A payment request says what left the pharmacy and when.
 *
 * The method, the reference and the note are free text on purpose: the specification names no supplier payment
 * methods, so a closed list would be a business rule the owner never made. They are length-checked and nothing
 * more.
 */
export interface CreateSupplierPaymentInput {
  supplierId: string;
  purchaseInvoiceId?: string;
  amount: string;
  paidOn: Date;
  method: string;
  reference?: string;
  note?: string;
}

const MONEY_PATTERN = /^\d{1,12}(\.\d{1,2})?$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const UUID_PATTERN =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const METHOD_MAX = 40;
const REFERENCE_MAX = 100;
const NOTE_MAX = 200;

function asRecord(input: unknown): Record<string, unknown> {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new BadRequestException(['body must be an object']);
  }
  return input as Record<string, unknown>;
}

function readUuid(
  value: unknown,
  field: string,
  problems: string[],
  required = true,
): string | undefined {
  const text = typeof value === 'string' ? value.trim() : '';
  if (text === '' && !required) {
    return undefined;
  }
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

function readPlainDate(
  value: unknown,
  field: string,
  problems: string[],
  required = true,
): Date | undefined {
  if (value === undefined || value === null || value === '') {
    if (required) {
      problems.push(`${field} is required`);
    }
    return undefined;
  }
  const text = typeof value === 'string' ? value.trim() : '';
  if (!DATE_PATTERN.test(text)) {
    problems.push(`${field} must be a date like 2026-12-24`);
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
  required = false,
): string | undefined {
  const text = typeof value === 'string' ? value.trim() : '';
  if (text === '') {
    if (required) {
      problems.push(`${field} is required`);
    }
    return undefined;
  }
  if (text.length > max) {
    problems.push(`${field} must be at most ${max} characters`);
    return undefined;
  }
  return text;
}

export function parseCreateSupplierPayment(input: unknown): CreateSupplierPaymentInput {
  const body = asRecord(input);
  const problems: string[] = [];

  const supplierId = readUuid(body.supplierId, 'supplierId', problems);
  const purchaseInvoiceId = readUuid(body.purchaseInvoiceId, 'purchaseInvoiceId', problems, false);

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

  const paidOn = readPlainDate(body.paidOn, 'paidOn', problems);
  const method = readText(body.method, 'method', METHOD_MAX, problems, true);
  const reference = readText(body.reference, 'reference', REFERENCE_MAX, problems);
  const note = readText(body.note, 'note', NOTE_MAX, problems);

  if (problems.length > 0) {
    throw new BadRequestException(problems);
  }

  const parsed: CreateSupplierPaymentInput = {
    supplierId: supplierId as string,
    amount: amount as string,
    paidOn: paidOn as Date,
    method: method as string,
  };
  if (purchaseInvoiceId !== undefined) {
    parsed.purchaseInvoiceId = purchaseInvoiceId;
  }
  if (reference !== undefined) {
    parsed.reference = reference;
  }
  if (note !== undefined) {
    parsed.note = note;
  }
  return parsed;
}
