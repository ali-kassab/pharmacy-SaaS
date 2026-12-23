import { BadRequestException } from '@nestjs/common';
import { asQuery, parseLimit } from '../common/date-window';

export interface BatchesQuery {
  productId?: string;
  /** Only batches whose expiry date is on or before this calendar day. */
  expiringBy?: Date;
  limit: number;
}

const UUID_PATTERN =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 500;

/**
 * Reads the query of a batch list.
 *
 * `expiring` takes a plain calendar day, because an expiry date is a date, not an instant: a box that
 * expires on 31 December expires on that day in the pharmacy, and converting it through a timezone would
 * move the boundary for no reason.
 */
export function parseBatchesQuery(input: unknown): BatchesQuery {
  const query = asQuery(input);
  const problems: string[] = [];

  const limit = parseLimit(query.limit, DEFAULT_LIMIT, MAX_LIMIT, problems);

  let productId: string | undefined;
  const rawProduct = query.productId;
  if (rawProduct !== undefined && rawProduct !== null && rawProduct !== '') {
    const text = typeof rawProduct === 'string' ? rawProduct.trim() : '';
    if (!UUID_PATTERN.test(text)) {
      problems.push('productId must be a UUID');
    } else {
      productId = text;
    }
  }

  let expiringBy: Date | undefined;
  const rawExpiring = query.expiring;
  if (rawExpiring !== undefined && rawExpiring !== null && rawExpiring !== '') {
    const text = typeof rawExpiring === 'string' ? rawExpiring.trim() : '';
    const parsed = new Date(`${text}T00:00:00.000Z`);
    if (
      !DAY_PATTERN.test(text) ||
      Number.isNaN(parsed.getTime()) ||
      parsed.toISOString().slice(0, 10) !== text
    ) {
      problems.push('expiring must be a real calendar date in YYYY-MM-DD form');
    } else {
      expiringBy = parsed;
    }
  }

  if (problems.length > 0) {
    throw new BadRequestException(problems);
  }

  return {
    limit,
    ...(productId === undefined ? {} : { productId }),
    ...(expiringBy === undefined ? {} : { expiringBy }),
  };
}
