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

export interface LowStockQuery {
  threshold: string;
  limit: number;
}

/**
 * Reads the query of the reconciliation reading. It takes a page size and nothing else: the reading is of the shelf as
 * it stands now, so a window would only invite the question of which window the batches should be summed over.
 */
export function parseReconciliationQuery(input: unknown): { limit: number } {
  const query = asQuery(input);
  const problems: string[] = [];

  const limit = parseLimit(query.limit, 100, 500, problems);

  if (problems.length > 0) {
    throw new BadRequestException(problems);
  }

  return { limit };
}

/**
 * Reads the query of the low-stock reading: the threshold is required, because what counts as low is the caller's
 * judgement and not a rule this API should invent, and the page size is optional.
 */
export function parseLowStockQuery(input: unknown): LowStockQuery {
  const query = asQuery(input);
  const problems: string[] = [];

  const limit = parseLimit(query.limit, 100, 500, problems);

  const rawThreshold = query.threshold;
  const text = typeof rawThreshold === 'string' ? rawThreshold.trim() : '';
  let threshold: string | undefined;
  if (text === '') {
    problems.push('threshold is required');
  } else if (!/^\d{1,9}(\.\d{1,3})?$/.test(text)) {
    problems.push('threshold must be a quantity with at most three decimals');
  } else {
    threshold = text;
  }

  if (problems.length > 0) {
    throw new BadRequestException(problems);
  }

  return { threshold: threshold as string, limit };
}
