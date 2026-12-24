import { BadRequestException } from '@nestjs/common';

/**
 * A purchase invoice request carries what the supplier's paper says: which supplier, which branch received it,
 * the supplier's own number, the dates, and the lines with the cost they were invoiced at.
 *
 * The subtotal, the discount, the tax and the total are computed here from the lines and the two adjustments,
 * never taken from the body, so a client cannot state a total that disagrees with its own lines.
 */
export interface PurchaseInvoiceLineInput {
  productId: string;
  quantity: string;
  unitCost: string;
}

export interface CreatePurchaseInvoiceInput {
  branchId: string;
  supplierId: string;
  purchaseOrderId?: string;
  invoiceNumber: string;
  invoiceDate: Date;
  dueDate?: Date;
  discountTotal?: string;
  taxTotal?: string;
  note?: string;
  lines: PurchaseInvoiceLineInput[];
}

const QUANTITY_PATTERN = /^\d{1,10}(\.\d{1,3})?$/;
const COST_PATTERN = /^\d{1,12}(\.\d{1,4})?$/;
const MONEY_PATTERN = /^\d{1,12}(\.\d{1,2})?$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const UUID_PATTERN =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

/** A supplier invoice with more lines than this is a data-entry mistake or an attack. */
const MAX_LINES = 200;
const NUMBER_MAX = 60;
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

function readMoney(
  value: unknown,
  field: string,
  problems: string[],
  required: boolean,
): string | undefined {
  if (value === undefined || value === null || value === '') {
    if (required) {
      problems.push(`${field} is required`);
    }
    return undefined;
  }
  const text = typeof value === 'string' ? value.trim() : '';
  if (!MONEY_PATTERN.test(text)) {
    problems.push(`${field} must be a non-negative amount with at most two decimals`);
    return undefined;
  }
  return text;
}

function readLines(rawLines: unknown, problems: string[]): PurchaseInvoiceLineInput[] {
  const lines: PurchaseInvoiceLineInput[] = [];
  const seen = new Set<string>();

  if (!Array.isArray(rawLines)) {
    problems.push('lines is required and must be an array');
    return lines;
  }
  if (rawLines.length === 0) {
    problems.push('lines must contain at least one line');
    return lines;
  }
  if (rawLines.length > MAX_LINES) {
    problems.push(`lines must contain at most ${MAX_LINES} lines`);
    return lines;
  }

  rawLines.forEach((rawLine, index) => {
    const label = `lines[${index}]`;
    if (typeof rawLine !== 'object' || rawLine === null || Array.isArray(rawLine)) {
      problems.push(`${label} must be an object`);
      return;
    }
    const line = rawLine as Record<string, unknown>;

    const productId = readUuid(line.productId, `${label}.productId`, problems);

    const rawQuantity = typeof line.quantity === 'string' ? line.quantity.trim() : '';
    let quantity: string | undefined;
    if (rawQuantity === '') {
      problems.push(`${label}.quantity is required`);
    } else if (!QUANTITY_PATTERN.test(rawQuantity) || Number(rawQuantity) <= 0) {
      problems.push(
        `${label}.quantity must be a positive amount with at most three decimal places`,
      );
    } else {
      quantity = rawQuantity;
    }

    const rawCost = typeof line.unitCost === 'string' ? line.unitCost.trim() : '';
    let unitCost: string | undefined;
    if (rawCost === '') {
      problems.push(`${label}.unitCost is required`);
    } else if (!COST_PATTERN.test(rawCost)) {
      problems.push(`${label}.unitCost must be a non-negative amount with at most four decimals`);
    } else {
      unitCost = rawCost;
    }

    if (productId !== undefined) {
      if (seen.has(productId)) {
        problems.push(
          `${label}.productId repeats a product already in this invoice; send one line per product`,
        );
      }
      seen.add(productId);
    }

    if (productId !== undefined && quantity !== undefined && unitCost !== undefined) {
      lines.push({ productId, quantity, unitCost });
    }
  });

  return lines;
}

export function parseCreatePurchaseInvoice(input: unknown): CreatePurchaseInvoiceInput {
  const body = asRecord(input);
  const problems: string[] = [];

  const branchId = readUuid(body.branchId, 'branchId', problems);
  const supplierId = readUuid(body.supplierId, 'supplierId', problems);
  const purchaseOrderId = readUuid(body.purchaseOrderId, 'purchaseOrderId', problems, false);

  const invoiceNumber = typeof body.invoiceNumber === 'string' ? body.invoiceNumber.trim() : '';
  if (invoiceNumber === '') {
    problems.push('invoiceNumber is required');
  } else if (invoiceNumber.length > NUMBER_MAX) {
    problems.push(`invoiceNumber must be at most ${NUMBER_MAX} characters`);
  }

  const invoiceDate = readPlainDate(body.invoiceDate, 'invoiceDate', problems);
  const dueDate = readPlainDate(body.dueDate, 'dueDate', problems, false);
  if (invoiceDate !== undefined && dueDate !== undefined && dueDate < invoiceDate) {
    problems.push('dueDate must be on or after invoiceDate');
  }

  const discountTotal = readMoney(body.discountTotal, 'discountTotal', problems, false);
  const taxTotal = readMoney(body.taxTotal, 'taxTotal', problems, false);

  const note =
    typeof body.note === 'string' && body.note.trim() !== '' ? body.note.trim() : undefined;
  if (note !== undefined && note.length > NOTE_MAX) {
    problems.push(`note must be at most ${NOTE_MAX} characters`);
  }

  const lines = readLines(body.lines, problems);

  if (problems.length > 0) {
    throw new BadRequestException(problems);
  }

  const parsed: CreatePurchaseInvoiceInput = {
    branchId: branchId as string,
    supplierId: supplierId as string,
    invoiceNumber,
    invoiceDate: invoiceDate as Date,
    lines,
  };
  if (purchaseOrderId !== undefined) {
    parsed.purchaseOrderId = purchaseOrderId;
  }
  if (dueDate !== undefined) {
    parsed.dueDate = dueDate;
  }
  if (discountTotal !== undefined) {
    parsed.discountTotal = discountTotal;
  }
  if (taxTotal !== undefined) {
    parsed.taxTotal = taxTotal;
  }
  if (note !== undefined) {
    parsed.note = note;
  }
  return parsed;
}
