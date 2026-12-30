import { BadRequestException } from '@nestjs/common';

/**
 * What the person closing the till counted.
 *
 * The expected figure is not on the body: it is the day's own arithmetic, and a counter that could send it could
 * make any difference look like a balance. The note is where an explanation of a difference belongs.
 */
export interface CreateCashCountInput {
  date?: string;
  countedAmount: string;
  note?: string;
}

const MONEY_PATTERN = /^\d{1,12}(\.\d{1,2})?$/;
const MAX_NOTE = 200;

function asRecord(input: unknown): Record<string, unknown> {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new BadRequestException(['body must be an object']);
  }
  return input as Record<string, unknown>;
}

export function parseCashCount(input: unknown): CreateCashCountInput {
  const body = asRecord(input);
  const problems: string[] = [];

  let date: string | undefined;
  if (body.date !== undefined && body.date !== null && body.date !== '') {
    const text = typeof body.date === 'string' ? body.date.trim() : '';
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(text) ||
      Number.isNaN(new Date(`${text}T00:00:00Z`).getTime())
    ) {
      problems.push('date must be a calendar date like 2026-12-25');
    } else {
      date = text;
    }
  }

  const countedAmount = typeof body.countedAmount === 'string' ? body.countedAmount.trim() : '';
  if (countedAmount === '') {
    problems.push('countedAmount is required');
  } else if (!MONEY_PATTERN.test(countedAmount)) {
    problems.push('countedAmount must be an amount with at most two decimal places');
  }

  const rawNote = typeof body.note === 'string' ? body.note.trim() : '';
  if (rawNote.length > MAX_NOTE) {
    problems.push(`note must be at most ${MAX_NOTE} characters`);
  }

  if (problems.length > 0) {
    throw new BadRequestException(problems);
  }

  const parsed: CreateCashCountInput = { countedAmount };
  if (date !== undefined) {
    parsed.date = date;
  }
  if (rawNote !== '') {
    parsed.note = rawNote;
  }
  return parsed;
}
