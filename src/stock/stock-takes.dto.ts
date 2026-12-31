import { BadRequestException } from '@nestjs/common';

/**
 * A stocktake says what a person counted, never what the books say.
 *
 * The system quantity is read at the moment the count is applied, so the difference is the one that was found rather
 * than the one the counter expected. A line that names no product, or counts less than nothing, is refused.
 */
export interface StockTakeLineInput {
  productId: string;
  /** Optional: the batch counted, when the count is of one box's batch rather than the product's whole shelf. */
  batchId?: string;
  countedQuantity: string;
}

export interface CreateStockTakeInput {
  lines: StockTakeLineInput[];
  day?: string;
  note?: string;
}

const QUANTITY_PATTERN = /^\d{1,10}(\.\d{1,3})?$/;
const UUID_PATTERN =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const MAX_LINES = 500;
const MAX_NOTE = 200;

function asRecord(input: unknown): Record<string, unknown> {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new BadRequestException(['body must be an object']);
  }
  return input as Record<string, unknown>;
}

export function parseCreateStockTake(input: unknown): CreateStockTakeInput {
  const body = asRecord(input);
  const problems: string[] = [];
  const lines: StockTakeLineInput[] = [];
  // A product is counted once in a count: either as a whole shelf or by its batches, never both, because the whole
  // shelf already contains the batches and counting both would apply the same stock twice. Two different batches of
  // one product are separate lines, and the same batch twice is refused for the same reason.
  const countedAsWhole = new Set<string>();
  const batchesByProduct = new Map<string, Set<string>>();

  if (!Array.isArray(body.lines)) {
    problems.push('lines is required and must be an array');
  } else if (body.lines.length === 0) {
    problems.push('lines must contain at least one line');
  } else if (body.lines.length > MAX_LINES) {
    problems.push(`lines must contain at most ${MAX_LINES} lines`);
  } else {
    body.lines.forEach((rawLine, index) => {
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

      let batchId: string | undefined;
      if (line.batchId !== undefined && line.batchId !== null && line.batchId !== '') {
        const text = typeof line.batchId === 'string' ? line.batchId.trim() : '';
        if (!UUID_PATTERN.test(text)) {
          problems.push(`${label}.batchId must be a UUID`);
          return;
        }
        batchId = text;
      }

      const batches = batchesByProduct.get(productId);
      if (batchId === undefined) {
        if (countedAsWhole.has(productId)) {
          problems.push(`${label}.productId repeats a product already counted`);
          return;
        }
        if (batches !== undefined) {
          problems.push(
            `${label}.productId counts a product whose batches are already counted; count the product or its batches, never both`,
          );
          return;
        }
        countedAsWhole.add(productId);
      } else {
        if (countedAsWhole.has(productId)) {
          problems.push(
            `${label}.batchId counts a batch of a product already counted as a whole; count the product or its batches, never both`,
          );
          return;
        }
        if (batches !== undefined && batches.has(batchId)) {
          problems.push(`${label}.batchId repeats a batch already counted`);
          return;
        }
        if (batches === undefined) {
          batchesByProduct.set(productId, new Set([batchId]));
        } else {
          batches.add(batchId);
        }
      }

      const countedQuantity =
        typeof line.countedQuantity === 'string' ? line.countedQuantity.trim() : '';
      if (countedQuantity === '') {
        problems.push(`${label}.countedQuantity is required`);
        return;
      }
      if (!QUANTITY_PATTERN.test(countedQuantity)) {
        problems.push(
          `${label}.countedQuantity must be a quantity with at most three decimal places`,
        );
        return;
      }

      lines.push(
        batchId === undefined
          ? { productId, countedQuantity }
          : { productId, batchId, countedQuantity },
      );
    });
  }

  let day: string | undefined;
  if (body.day !== undefined && body.day !== null && body.day !== '') {
    const text = typeof body.day === 'string' ? body.day.trim() : '';
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(text) ||
      Number.isNaN(new Date(`${text}T00:00:00Z`).getTime())
    ) {
      problems.push('day must be a calendar date like 2026-12-30');
    } else {
      day = text;
    }
  }

  const rawNote = typeof body.note === 'string' ? body.note.trim() : '';
  if (rawNote.length > MAX_NOTE) {
    problems.push(`note must be at most ${MAX_NOTE} characters`);
  }

  if (problems.length > 0) {
    throw new BadRequestException(problems);
  }

  const parsed: CreateStockTakeInput = { lines };
  if (day !== undefined) {
    parsed.day = day;
  }
  if (rawNote !== '') {
    parsed.note = rawNote;
  }
  return parsed;
}
