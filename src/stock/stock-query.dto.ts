import { BadRequestException } from '@nestjs/common';
import { asQuery, DateWindow, parseDateWindow, parseLimit } from '../common/date-window';

export interface MovementsQuery extends DateWindow {
  productId?: string;
  limit: number;
}

const UUID_PATTERN =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 500;

/**
 * Reads the query of a stock movement list: an optional product, an optional window and a page size.
 *
 * The default is larger than the other lists because a movement log is read in bulk when a shelf is
 * reconciled, and the entries are small.
 */
export function parseMovementsQuery(input: unknown): MovementsQuery {
  const query = asQuery(input);
  const window = parseDateWindow(query);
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

  if (problems.length > 0) {
    throw new BadRequestException(problems);
  }

  return productId === undefined ? { ...window, limit } : { ...window, limit, productId };
}

export interface LedgerQuery extends DateWindow {
  productId: string;
  limit: number;
}

/**
 * Reads the query of a stock ledger: one product, an optional window and a page size.
 *
 * The product is required here, unlike the movement list: a ledger is the story of one shelf, and a ledger of every
 * product at once is the movement list.
 */
export function parseLedgerQuery(input: unknown): LedgerQuery {
  const query = asQuery(input);
  const window = parseDateWindow(query);
  const problems: string[] = [];

  const limit = parseLimit(query.limit, 500, 2000, problems);

  const rawProduct = query.productId;
  const text = typeof rawProduct === 'string' ? rawProduct.trim() : '';
  if (text === '') {
    problems.push('productId is required');
  } else if (!UUID_PATTERN.test(text)) {
    problems.push('productId must be a UUID');
  }

  if (problems.length > 0) {
    throw new BadRequestException(problems);
  }

  return { ...window, limit, productId: text };
}
