import { BadRequestException } from '@nestjs/common';

export type AdjustReason = 'ADJUSTMENT' | 'DAMAGE' | 'EXPIRY';

export interface ReceiveStockInput {
  productId: string;
  quantity: string;
  batchNumber?: string;
  expiryDate?: string;
  referenceType?: string;
  referenceId?: string;
}

export interface AdjustStockInput {
  productId: string;
  quantityDelta: string;
  reason: AdjustReason;
  note?: string;
}

const QUANTITY_PATTERN = /^\d{1,10}(\.\d{1,3})?$/;
const DELTA_PATTERN = /^-?\d{1,10}(\.\d{1,3})?$/;
const UUID_PATTERN =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const ADJUST_REASONS: readonly AdjustReason[] = ['ADJUSTMENT', 'DAMAGE', 'EXPIRY'];

function asRecord(input: unknown): Record<string, unknown> {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new BadRequestException(['body must be an object']);
  }
  return input as Record<string, unknown>;
}

function readUuid(value: unknown, field: string, problems: string[]): string | undefined {
  const text = typeof value === 'string' ? value.trim() : '';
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

function readDate(value: unknown, field: string, problems: string[]): string | undefined {
  if (value === undefined || value === null || value === '') {
    return undefined;
  }
  const text = typeof value === 'string' ? value.trim() : '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || Number.isNaN(Date.parse(text))) {
    problems.push(`${field} must be a date in YYYY-MM-DD form`);
    return undefined;
  }
  return text;
}

export function parseReceiveStock(input: unknown): ReceiveStockInput {
  const body = asRecord(input);
  const problems: string[] = [];

  const productId = readUuid(body.productId, 'productId', problems);

  const rawQuantity = typeof body.quantity === 'string' ? body.quantity.trim() : '';
  let quantity: string | undefined;
  if (rawQuantity === '') {
    problems.push('quantity is required');
  } else if (!QUANTITY_PATTERN.test(rawQuantity) || Number(rawQuantity) <= 0) {
    problems.push('quantity must be a positive amount with at most three decimal places');
  } else {
    quantity = rawQuantity;
  }

  const batchNumber =
    typeof body.batchNumber === 'string' && body.batchNumber.trim() !== ''
      ? body.batchNumber.trim()
      : undefined;
  if (batchNumber !== undefined && batchNumber.length > 64) {
    problems.push('batchNumber must be at most 64 characters');
  }

  const expiryDate = readDate(body.expiryDate, 'expiryDate', problems);

  const referenceType =
    typeof body.referenceType === 'string' && body.referenceType.trim() !== ''
      ? body.referenceType.trim()
      : undefined;
  const referenceId =
    typeof body.referenceId === 'string' && body.referenceId.trim() !== ''
      ? body.referenceId.trim()
      : undefined;

  if (problems.length > 0) {
    throw new BadRequestException(problems);
  }

  const parsed: ReceiveStockInput = {
    productId: productId as string,
    quantity: quantity as string,
  };
  if (batchNumber !== undefined) {
    parsed.batchNumber = batchNumber;
  }
  if (expiryDate !== undefined) {
    parsed.expiryDate = expiryDate;
  }
  if (referenceType !== undefined) {
    parsed.referenceType = referenceType;
  }
  if (referenceId !== undefined) {
    parsed.referenceId = referenceId;
  }
  return parsed;
}

export function parseAdjustStock(input: unknown): AdjustStockInput {
  const body = asRecord(input);
  const problems: string[] = [];

  const productId = readUuid(body.productId, 'productId', problems);

  const rawDelta = typeof body.quantityDelta === 'string' ? body.quantityDelta.trim() : '';
  let quantityDelta: string | undefined;
  if (rawDelta === '') {
    problems.push('quantityDelta is required');
  } else if (!DELTA_PATTERN.test(rawDelta) || Number(rawDelta) === 0) {
    problems.push(
      'quantityDelta must be a non-zero amount with at most three decimal places, negative to reduce',
    );
  } else {
    quantityDelta = rawDelta;
  }

  let reason: AdjustReason | undefined;
  if (typeof body.reason !== 'string' || !ADJUST_REASONS.includes(body.reason as AdjustReason)) {
    problems.push(`reason must be one of ${ADJUST_REASONS.join(', ')}`);
  } else {
    reason = body.reason as AdjustReason;
  }

  const note =
    typeof body.note === 'string' && body.note.trim() !== '' ? body.note.trim() : undefined;
  if (note !== undefined && note.length > 200) {
    problems.push('note must be at most 200 characters');
  }

  if (problems.length > 0) {
    throw new BadRequestException(problems);
  }

  const parsed: AdjustStockInput = {
    productId: productId as string,
    quantityDelta: quantityDelta as string,
    reason: reason as AdjustReason,
  };
  if (note !== undefined) {
    parsed.note = note;
  }
  return parsed;
}

export interface TransferStockInput {
  productId: string;
  toBranchId: string;
  quantity: string;
  note?: string;
}

export function parseTransferStock(input: unknown): TransferStockInput {
  const body = asRecord(input);
  const problems: string[] = [];

  const productId = readUuid(body.productId, 'productId', problems);
  const toBranchId = readUuid(body.toBranchId, 'toBranchId', problems);

  const rawQuantity = typeof body.quantity === 'string' ? body.quantity.trim() : '';
  let quantity: string | undefined;
  if (rawQuantity === '') {
    problems.push('quantity is required');
  } else if (!QUANTITY_PATTERN.test(rawQuantity) || Number(rawQuantity) <= 0) {
    problems.push('quantity must be a positive amount with at most three decimal places');
  } else {
    quantity = rawQuantity;
  }

  const note =
    typeof body.note === 'string' && body.note.trim() !== '' ? body.note.trim() : undefined;
  if (note !== undefined && note.length > 200) {
    problems.push('note must be at most 200 characters');
  }

  if (problems.length > 0) {
    throw new BadRequestException(problems);
  }

  const parsed: TransferStockInput = {
    productId: productId as string,
    toBranchId: toBranchId as string,
    quantity: quantity as string,
  };
  if (note !== undefined) {
    parsed.note = note;
  }
  return parsed;
}
