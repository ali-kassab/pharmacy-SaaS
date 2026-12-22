import { BadRequestException } from '@nestjs/common';
import { asQuery, DateWindow, parseDateWindow, parseLimit } from '../common/date-window';

export { DISPLAY_TIME_ZONE } from '../common/date-window';

export type SalesWindow = DateWindow;

export interface ParsedListSalesQuery extends SalesWindow {
  limit: number;
}

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

/** Reads a date window. The rules live in common/date-window so every list endpoint shares them. */
export function parseSalesWindow(input: unknown): SalesWindow {
  return parseDateWindow(input);
}

/** Reads the query of a sales list: a window and a page size. */
export function parseListSalesQuery(input: unknown): ParsedListSalesQuery {
  const query = asQuery(input);
  const window = parseSalesWindow(query);
  const problems: string[] = [];

  const limit = parseLimit(query.limit, DEFAULT_LIMIT, MAX_LIMIT, problems);

  if (problems.length > 0) {
    throw new BadRequestException(problems);
  }

  return { ...window, limit };
}
