import { BadRequestException } from '@nestjs/common';

export interface CreateProductInput {
  name: string;
  unit: string;
  sellPrice: string;
  barcode?: string;
  medicineId?: string;
}

export interface UpdateProductInput {
  name?: string;
  unit?: string;
  sellPrice?: string;
  barcode?: string | null;
  medicineId?: string | null;
  isActive?: boolean;
}

const NAME_MAX = 160;
const UNIT_MAX = 32;
const BARCODE_MAX = 64;
const PRICE_PATTERN = /^\d{1,10}(\.\d{1,4})?$/;
const UUID_PATTERN =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

function asRecord(input: unknown): Record<string, unknown> {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new BadRequestException(['body must be an object']);
  }
  return input as Record<string, unknown>;
}

function readText(
  value: unknown,
  field: string,
  max: number,
  problems: string[],
): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  const text = typeof value === 'string' ? value.trim() : '';
  if (text === '') {
    problems.push(`${field} is required`);
    return undefined;
  }
  if (text.length > max) {
    problems.push(`${field} must be at most ${max} characters`);
    return undefined;
  }
  return text;
}

/**
 * Money arrives as a string and is validated as one: a float would already have lost the fourth
 * decimal place before it reached this function, and section 9 forbids floating point for money.
 */
function readPrice(value: unknown, problems: string[]): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  const raw =
    typeof value === 'string' ? value.trim() : typeof value === 'number' ? String(value) : '';
  if (raw === '') {
    problems.push('sellPrice is required');
    return undefined;
  }
  if (!PRICE_PATTERN.test(raw)) {
    problems.push('sellPrice must be a positive amount with at most four decimal places');
    return undefined;
  }
  if (Number(raw) <= 0) {
    problems.push('sellPrice must be greater than zero');
    return undefined;
  }
  return raw;
}

function readBarcode(value: unknown, problems: string[]): string | null | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (value === null) {
    return null;
  }
  const barcode = typeof value === 'string' ? value.trim() : '';
  if (barcode === '') {
    return null;
  }
  if (barcode.length > BARCODE_MAX) {
    problems.push(`barcode must be at most ${BARCODE_MAX} characters`);
    return undefined;
  }
  return barcode;
}

function readMedicineId(value: unknown, problems: string[]): string | null | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (value === null) {
    return null;
  }
  const id = typeof value === 'string' ? value.trim() : '';
  if (!UUID_PATTERN.test(id)) {
    problems.push('medicineId must be a UUID or null');
    return undefined;
  }
  return id;
}

export function parseCreateProduct(input: unknown): CreateProductInput {
  const body = asRecord(input);
  const problems: string[] = [];

  if (body.name === undefined) {
    problems.push('name is required');
  }
  if (body.unit === undefined) {
    problems.push('unit is required');
  }
  if (body.sellPrice === undefined) {
    problems.push('sellPrice is required');
  }

  const name = readText(body.name, 'name', NAME_MAX, problems);
  const unit = readText(body.unit, 'unit', UNIT_MAX, problems);
  const sellPrice = readPrice(body.sellPrice, problems);
  const barcode = readBarcode(body.barcode, problems);
  const medicineId = readMedicineId(body.medicineId, problems);

  if (problems.length > 0) {
    throw new BadRequestException(problems);
  }

  const product: CreateProductInput = {
    name: name as string,
    unit: unit as string,
    sellPrice: sellPrice as string,
  };
  if (barcode !== undefined && barcode !== null) {
    product.barcode = barcode;
  }
  if (medicineId !== undefined && medicineId !== null) {
    product.medicineId = medicineId;
  }
  return product;
}

/**
 * A partial update. Unknown fields are refused rather than ignored, and `null` is meaningful for
 * barcode and medicineId: it clears them, which is different from omitting them.
 */
export function parseUpdateProduct(input: unknown): UpdateProductInput {
  const body = asRecord(input);
  const problems: string[] = [];
  const allowed = ['name', 'unit', 'sellPrice', 'barcode', 'medicineId', 'isActive'];

  for (const key of Object.keys(body)) {
    if (!allowed.includes(key)) {
      problems.push(`${key} is not a field of a product`);
    }
  }

  const name = readText(body.name, 'name', NAME_MAX, problems);
  const unit = readText(body.unit, 'unit', UNIT_MAX, problems);
  const sellPrice = readPrice(body.sellPrice, problems);
  const barcode = readBarcode(body.barcode, problems);
  const medicineId = readMedicineId(body.medicineId, problems);

  let isActive: boolean | undefined;
  if (body.isActive !== undefined) {
    if (typeof body.isActive !== 'boolean') {
      problems.push('isActive must be true or false');
    } else {
      isActive = body.isActive;
    }
  }

  if (problems.length > 0) {
    throw new BadRequestException(problems);
  }

  const update: UpdateProductInput = {};
  if (name !== undefined) {
    update.name = name;
  }
  if (unit !== undefined) {
    update.unit = unit;
  }
  if (sellPrice !== undefined) {
    update.sellPrice = sellPrice;
  }
  if (barcode !== undefined) {
    update.barcode = barcode;
  }
  if (medicineId !== undefined) {
    update.medicineId = medicineId;
  }
  if (isActive !== undefined) {
    update.isActive = isActive;
  }

  if (Object.keys(update).length === 0) {
    throw new BadRequestException([
      'provide at least one of name, unit, sellPrice, barcode, medicineId or isActive',
    ]);
  }

  return update;
}
