import { BadRequestException } from '@nestjs/common';

/**
 * A return says what came back and why, never how much money that is worth.
 *
 * The price and the discount come from the sale line being returned, for the same reason a sale takes its price from
 * the product: a counter that can name the refund can refund more than the customer paid. The reason is required,
 * because a return with no reason is the one an auditor will ask about.
 */
export interface ReturnLineInput {
  productId: string;
  quantity: string;
}

export type RefundMethodInput = 'CASH' | 'CARD' | 'STORE_CREDIT';

export interface CreateReturnInput {
  lines: ReturnLineInput[];
  reason: string;
  /** Optional: where the money goes back to. Left out, the sale's own tender decides it. */
  refundMethod?: RefundMethodInput;
}

const QUANTITY_PATTERN = /^\d{1,10}(\.\d{1,3})?$/;
const UUID_PATTERN =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const REFUND_METHODS: readonly RefundMethodInput[] = ['CASH', 'CARD', 'STORE_CREDIT'];

const MAX_LINES = 50;
const MIN_REASON = 3;
const MAX_REASON = 200;

function asRecord(input: unknown): Record<string, unknown> {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new BadRequestException(['body must be an object']);
  }
  return input as Record<string, unknown>;
}

export function parseCreateReturn(input: unknown): CreateReturnInput {
  const body = asRecord(input);
  const problems: string[] = [];

  const lines: ReturnLineInput[] = [];
  const rawLines = body.lines;

  if (!Array.isArray(rawLines)) {
    problems.push('lines is required and must be an array');
  } else if (rawLines.length === 0) {
    problems.push('lines must contain at least one line');
  } else if (rawLines.length > MAX_LINES) {
    problems.push(`lines must contain at most ${MAX_LINES} lines`);
  } else {
    const seen = new Set<string>();
    rawLines.forEach((rawLine, index) => {
      const label = `lines[${index}]`;
      if (typeof rawLine !== 'object' || rawLine === null || Array.isArray(rawLine)) {
        problems.push(`${label} must be an object`);
        return;
      }
      const line = rawLine as Record<string, unknown>;

      const productId = typeof line.productId === 'string' ? line.productId.trim() : '';
      if (productId === '') {
        problems.push(`${label}.productId is required`);
        return;
      }
      if (!UUID_PATTERN.test(productId)) {
        problems.push(`${label}.productId must be a UUID`);
        return;
      }
      if (seen.has(productId)) {
        problems.push(`${label}.productId repeats a product already in this return`);
        return;
      }
      seen.add(productId);

      const rawQuantity = typeof line.quantity === 'string' ? line.quantity.trim() : '';
      if (rawQuantity === '') {
        problems.push(`${label}.quantity is required`);
        return;
      }
      if (!QUANTITY_PATTERN.test(rawQuantity) || Number(rawQuantity) <= 0) {
        problems.push(
          `${label}.quantity must be a positive amount with at most three decimal places`,
        );
        return;
      }

      lines.push({ productId, quantity: rawQuantity });
    });
  }

  const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
  if (reason.length < MIN_REASON) {
    problems.push(`reason is required and must be at least ${MIN_REASON} characters`);
  } else if (reason.length > MAX_REASON) {
    problems.push(`reason must be at most ${MAX_REASON} characters`);
  }

  let refundMethod: RefundMethodInput | undefined;
  if (body.refundMethod !== undefined && body.refundMethod !== null && body.refundMethod !== '') {
    const raw = typeof body.refundMethod === 'string' ? body.refundMethod.trim() : '';
    if (!REFUND_METHODS.includes(raw as RefundMethodInput)) {
      problems.push(`refundMethod must be one of ${REFUND_METHODS.join(', ')}`);
    } else {
      refundMethod = raw as RefundMethodInput;
    }
  }

  if (problems.length > 0) {
    throw new BadRequestException(problems);
  }

  const parsed: CreateReturnInput = { lines, reason };
  if (refundMethod !== undefined) {
    parsed.refundMethod = refundMethod;
  }
  return parsed;
}
