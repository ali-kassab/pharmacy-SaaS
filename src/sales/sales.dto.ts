import { BadRequestException } from '@nestjs/common';

/**
 * A sale request carries what was sold and how much of it, never the price.
 *
 * The price comes from the product record at the moment of sale, because a client that sends its
 * own price is a client that can decide what it pays. A `unitPrice` in the body is ignored, and a
 * test asserts that ignoring it changes nothing.
 */
export interface SaleLineInput {
  productId: string;
  quantity: string;
  discount?: string;
  /** Optional: the batch the operator took the box from, overriding the expiry order. */
  batchId?: string;
}

export type PaymentMethodInput = 'CASH' | 'CARD';

export interface SalePaymentInput {
  method: PaymentMethodInput;
  amount: string;
}

export interface CreateSaleInput {
  lines: SaleLineInput[];
  note?: string;
  /** Optional: the customer the sale belongs to. A walk-in sale has none. */
  customerId?: string;
  /** Optional: how the counter was paid. Given, it must add up to the sale exactly. */
  payments?: SalePaymentInput[];
}

const QUANTITY_PATTERN = /^\d{1,10}(\.\d{1,3})?$/;
const MONEY_PATTERN = /^\d{1,12}(\.\d{1,2})?$/;
const UUID_PATTERN =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

/** A cart with more lines than this is a data-entry mistake or an attack, not a sale. */
const MAX_LINES = 100;

/** The counter takes cash and card. A split across the two is normal; four tenders is already unusual. */
const PAYMENT_METHODS: readonly PaymentMethodInput[] = ['CASH', 'CARD'];
const MAX_PAYMENTS = 4;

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

/**
 * The tenders on a sale, shared by the sale that takes them as it is rung up and the sale whose till forgot to.
 *
 * Left out entirely means no tender was recorded, which is what a walk-in sale looks like; an empty list is refused,
 * because a sale that says it was paid by nothing is a mistake rather than a choice.
 */
function parsePayments(value: unknown, problems: string[]): SalePaymentInput[] {
  const payments: SalePaymentInput[] = [];
  if (value === undefined || value === null) {
    return payments;
  }
  if (!Array.isArray(value)) {
    problems.push('payments must be an array');
    return payments;
  }
  if (value.length === 0) {
    problems.push('payments must contain at least one tender, or be left out');
    return payments;
  }
  if (value.length > MAX_PAYMENTS) {
    problems.push(`payments must contain at most ${MAX_PAYMENTS} tenders`);
    return payments;
  }
  value.forEach((rawPayment, index) => {
    const label = `payments[${index}]`;
    if (typeof rawPayment !== 'object' || rawPayment === null || Array.isArray(rawPayment)) {
      problems.push(`${label} must be an object`);
      return;
    }
    const payment = rawPayment as Record<string, unknown>;
    const method = typeof payment.method === 'string' ? payment.method.trim() : '';
    if (!PAYMENT_METHODS.includes(method as PaymentMethodInput)) {
      problems.push(`${label}.method must be one of ${PAYMENT_METHODS.join(', ')}`);
      return;
    }
    const rawAmount = typeof payment.amount === 'string' ? payment.amount.trim() : '';
    if (!MONEY_PATTERN.test(rawAmount) || Number(rawAmount) <= 0) {
      problems.push(`${label}.amount must be a positive amount with at most two decimal places`);
      return;
    }
    payments.push({ method: method as PaymentMethodInput, amount: rawAmount });
  });
  return payments;
}

export interface RecordPaymentsInput {
  payments: SalePaymentInput[];
}

/** The body that records how a sale was paid after the fact: tenders, and nothing else. */
export function parseRecordPayments(input: unknown): RecordPaymentsInput {
  const body = asRecord(input);
  const problems: string[] = [];
  const payments = parsePayments(body.payments, problems);

  if (body.payments === undefined || body.payments === null) {
    problems.push('payments is required');
  }

  if (problems.length > 0) {
    throw new BadRequestException(problems);
  }
  return { payments };
}

export function parseCreateSale(input: unknown): CreateSaleInput {
  const body = asRecord(input);
  const problems: string[] = [];

  const rawLines = body.lines;
  const lines: SaleLineInput[] = [];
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
      const batchId = readUuid(line.batchId, `${label}.batchId`, problems, false);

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

      let discount: string | undefined;
      if (line.discount !== undefined && line.discount !== null && line.discount !== '') {
        const rawDiscount = typeof line.discount === 'string' ? line.discount.trim() : '';
        if (!MONEY_PATTERN.test(rawDiscount)) {
          problems.push(
            `${label}.discount must be a non-negative amount with at most two decimal places`,
          );
        } else {
          discount = rawDiscount;
        }
      }

      if (productId !== undefined) {
        if (seen.has(productId)) {
          problems.push(
            `${label}.productId repeats a product already in this sale; send one line per product`,
          );
        }
        seen.add(productId);
      }

      if (productId !== undefined && quantity !== undefined) {
        const parsed: SaleLineInput = { productId, quantity };
        if (discount !== undefined) {
          parsed.discount = discount;
        }
        if (batchId !== undefined) {
          parsed.batchId = batchId;
        }
        lines.push(parsed);
      }
    });
  }

  const note =
    typeof body.note === 'string' && body.note.trim() !== '' ? body.note.trim() : undefined;
  if (note !== undefined && note.length > 200) {
    problems.push('note must be at most 200 characters');
  }

  const customerId = readUuid(body.customerId, 'customerId', problems, false);

  const payments = parsePayments(body.payments, problems);

  if (problems.length > 0) {
    throw new BadRequestException(problems);
  }

  const parsed: CreateSaleInput = { lines };
  if (note !== undefined) {
    parsed.note = note;
  }
  if (customerId !== undefined) {
    parsed.customerId = customerId;
  }
  if (payments.length > 0) {
    parsed.payments = payments;
  }
  return parsed;
}
