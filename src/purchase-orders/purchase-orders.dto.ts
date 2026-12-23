import { BadRequestException } from '@nestjs/common';

/**
 * A purchase order request carries what is being bought and at what cost.
 *
 * Unlike a sale, the cost is the client's to send: a purchase order is a statement of what the
 * pharmacy agreed to pay a supplier, and the supplier's price is not a column on the product. The
 * line total is computed here from the quantity and the unit cost, never taken from the body.
 */
export interface PurchaseOrderLineInput {
  productId: string;
  quantity: string;
  unitCost: string;
}

export interface CreatePurchaseOrderInput {
  supplierId: string;
  lines: PurchaseOrderLineInput[];
  note?: string;
  /** The day the supplier said the delivery would arrive, as a plain date. */
  expectedAt?: Date;
}

const QUANTITY_PATTERN = /^\d{1,10}(\.\d{1,3})?$/;
const COST_PATTERN = /^\d{1,12}(\.\d{1,4})?$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const UUID_PATTERN =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

/** An order with more lines than this is a data-entry mistake or an attack, not a delivery. */
const MAX_LINES = 200;
const NOTE_MAX = 200;
const LIMIT_DEFAULT = 50;
const LIMIT_MAX = 200;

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

/** A plain calendar date, refused if the calendar does not have it: 2026-02-30 is not a day. */
function readPlainDate(value: unknown, field: string, problems: string[]): Date | undefined {
  if (value === undefined || value === null || value === '') {
    return undefined;
  }
  const text = typeof value === 'string' ? value.trim() : '';
  if (!DATE_PATTERN.test(text)) {
    problems.push(`${field} must be a date like 2026-12-30`);
    return undefined;
  }
  const parsed = new Date(`${text}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== text) {
    problems.push(`${field} must be a real date`);
    return undefined;
  }
  return parsed;
}

/** The lines of an order, read the same way whether the order is being raised or rewritten. */
function readLines(rawLines: unknown, problems: string[]): PurchaseOrderLineInput[] {
  const lines: PurchaseOrderLineInput[] = [];
  const seen = new Set<string>();

  if (!Array.isArray(rawLines)) {
    problems.push('lines is required and must be an array');
  } else if (rawLines.length === 0) {
    problems.push('lines must contain at least one line');
  } else if (rawLines.length > MAX_LINES) {
    problems.push(`lines must contain at most ${MAX_LINES} lines`);
  } else {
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
            `${label}.productId repeats a product already in this order; send one line per product`,
          );
        }
        seen.add(productId);
      }

      if (productId !== undefined && quantity !== undefined && unitCost !== undefined) {
        lines.push({ productId, quantity, unitCost });
      }
    });
  }

  return lines;
}

export function parseCreatePurchaseOrder(input: unknown): CreatePurchaseOrderInput {
  const body = asRecord(input);
  const problems: string[] = [];

  const supplierId = readUuid(body.supplierId, 'supplierId', problems);

  const lines = readLines(body.lines, problems);

  const note =
    typeof body.note === 'string' && body.note.trim() !== '' ? body.note.trim() : undefined;
  if (note !== undefined && note.length > NOTE_MAX) {
    problems.push(`note must be at most ${NOTE_MAX} characters`);
  }

  const expectedAt = readPlainDate(body.expectedAt, 'expectedAt', problems);

  if (problems.length > 0) {
    throw new BadRequestException(problems);
  }

  const parsed: CreatePurchaseOrderInput = { supplierId: supplierId as string, lines };
  if (note !== undefined) {
    parsed.note = note;
  }
  if (expectedAt !== undefined) {
    parsed.expectedAt = expectedAt;
  }
  return parsed;
}

/**
 * Replacing the lines of a draft: the body carries the whole new set, not a patch.
 *
 * A draft is a working document, so the buyer sends what the order should contain now, and the lines
 * that are missing from the body are the ones being removed.
 */
export function parseReplacePurchaseOrderLines(input: unknown): PurchaseOrderLineInput[] {
  const body = asRecord(input);
  const problems: string[] = [];

  const lines = readLines(body.lines, problems);

  if (problems.length > 0) {
    throw new BadRequestException(problems);
  }

  return lines;
}

export interface ListPurchaseOrdersQuery {
  limit: number;
}

/** The list is newest first with a bounded page size; paging older orders is not designed yet. */
export function parseListPurchaseOrdersQuery(query: unknown): ListPurchaseOrdersQuery {
  const raw = (typeof query === 'object' && query !== null ? query : {}) as Record<string, unknown>;
  const problems: string[] = [];

  let limit = LIMIT_DEFAULT;
  if (raw.limit !== undefined && raw.limit !== '') {
    const text = typeof raw.limit === 'string' ? raw.limit.trim() : String(raw.limit);
    if (!/^\d{1,4}$/.test(text) || Number(text) < 1 || Number(text) > LIMIT_MAX) {
      problems.push(`limit must be a whole number between 1 and ${LIMIT_MAX}`);
    } else {
      limit = Number(text);
    }
  }

  if (problems.length > 0) {
    throw new BadRequestException(problems);
  }

  return { limit };
}
