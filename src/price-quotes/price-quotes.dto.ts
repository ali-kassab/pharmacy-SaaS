import { BadRequestException } from '@nestjs/common';

/**
 * A price quote says what one supplier wants for one product on one day.
 *
 * The cost is the client's to send, like a purchase order and unlike a sale: there is no column on the
 * product that holds what it costs.
 */
export interface CreatePriceQuoteInput {
  supplierId: string;
  productId: string;
  unitCost: string;
  quotedOn: Date;
  validUntil?: Date;
  note?: string;
}

export interface UpdatePriceQuoteInput {
  unitCost?: string;
  validUntil?: Date | null;
  note?: string | null;
}

export interface ListPriceQuotesQuery {
  supplierId?: string;
  productId?: string;
  limit: number;
}

const COST_PATTERN = /^\d{1,12}(\.\d{1,4})?$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const UUID_PATTERN =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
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

function readCost(value: unknown, problems: string[]): string | undefined {
  const text = typeof value === 'string' ? value.trim() : '';
  if (text === '') {
    problems.push('unitCost is required');
    return undefined;
  }
  if (!COST_PATTERN.test(text)) {
    problems.push('unitCost must be a non-negative amount with at most four decimals');
    return undefined;
  }
  return text;
}

function readNote(value: unknown, problems: string[]): string | null | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (value === null) {
    return null;
  }
  const text = typeof value === 'string' ? value.trim() : '';
  if (text === '') {
    return null;
  }
  if (text.length > NOTE_MAX) {
    problems.push(`note must be at most ${NOTE_MAX} characters`);
    return undefined;
  }
  return text;
}

export function parseCreatePriceQuote(input: unknown): CreatePriceQuoteInput {
  const body = asRecord(input);
  const problems: string[] = [];

  const supplierId = readUuid(body.supplierId, 'supplierId', problems);
  const productId = readUuid(body.productId, 'productId', problems);
  const unitCost = readCost(body.unitCost, problems);
  const quotedOn = readPlainDate(body.quotedOn, 'quotedOn', problems);
  const validUntil = readPlainDate(body.validUntil, 'validUntil', problems, false);
  const note = readNote(body.note, problems);

  if (quotedOn !== undefined && validUntil !== undefined && validUntil < quotedOn) {
    problems.push('validUntil must be on or after quotedOn');
  }

  if (problems.length > 0) {
    throw new BadRequestException(problems);
  }

  const parsed: CreatePriceQuoteInput = {
    supplierId: supplierId as string,
    productId: productId as string,
    unitCost: unitCost as string,
    quotedOn: quotedOn as Date,
  };
  if (validUntil !== undefined) {
    parsed.validUntil = validUntil;
  }
  if (typeof note === 'string') {
    parsed.note = note;
  }
  return parsed;
}

export function parseUpdatePriceQuote(input: unknown): UpdatePriceQuoteInput {
  const body = asRecord(input);
  const problems: string[] = [];

  const parsed: UpdatePriceQuoteInput = {};

  if (body.unitCost !== undefined) {
    const unitCost = readCost(body.unitCost, problems);
    if (unitCost !== undefined) {
      parsed.unitCost = unitCost;
    }
  }

  if (body.validUntil !== undefined) {
    const validUntil = readPlainDate(body.validUntil, 'validUntil', problems, false);
    if (validUntil !== undefined || body.validUntil === null || body.validUntil === '') {
      parsed.validUntil = validUntil ?? null;
    }
  }

  if (body.note !== undefined) {
    const note = readNote(body.note, problems);
    if (note !== undefined) {
      parsed.note = note;
    }
  }

  if (problems.length > 0) {
    throw new BadRequestException(problems);
  }

  if (Object.keys(parsed).length === 0) {
    throw new BadRequestException(['nothing to update: send unitCost, validUntil or note']);
  }

  return parsed;
}

export function parseListPriceQuotesQuery(query: unknown): ListPriceQuotesQuery {
  const raw = (typeof query === 'object' && query !== null ? query : {}) as Record<string, unknown>;
  const problems: string[] = [];

  const supplierId = readUuid(raw.supplierId, 'supplierId', problems, false);
  const productId = readUuid(raw.productId, 'productId', problems, false);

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

  const parsed: ListPriceQuotesQuery = { limit };
  if (supplierId !== undefined) {
    parsed.supplierId = supplierId;
  }
  if (productId !== undefined) {
    parsed.productId = productId;
  }
  return parsed;
}
