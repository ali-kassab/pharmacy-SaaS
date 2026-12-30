import { BadRequestException } from '@nestjs/common';

/**
 * Money the pharmacy paid out.
 *
 * The category is free text rather than a fixed list, because a pharmacy's costs are its own: a list invented here would
 * either be too short for the shop or full of entries nobody uses. The method is the one the payment already uses, so
 * cash out of the drawer can be told from a card payment.
 */
export interface CreateExpenseInput {
  category: string;
  amount: string;
  method: 'CASH' | 'CARD';
  spentOn?: string;
  note?: string;
}

const MONEY_PATTERN = /^\d{1,12}(\.\d{1,2})?$/;
const METHODS: readonly ('CASH' | 'CARD')[] = ['CASH', 'CARD'];
const MAX_CATEGORY = 40;
const MAX_NOTE = 200;

function asRecord(input: unknown): Record<string, unknown> {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new BadRequestException(['body must be an object']);
  }
  return input as Record<string, unknown>;
}

export function parseCreateExpense(input: unknown): CreateExpenseInput {
  const body = asRecord(input);
  const problems: string[] = [];

  // A category is the pharmacy's own words, so it is kept as written apart from the shape: lowercased and with its
  // spaces collapsed, so "Electricity", "electricity" and " electricity " are one category rather than three.
  const category =
    typeof body.category === 'string'
      ? body.category.trim().replace(/\s+/g, ' ').toLowerCase()
      : '';
  if (category.length < 2) {
    problems.push('category is required and must be at least 2 characters');
  } else if (category.length > MAX_CATEGORY) {
    problems.push(`category must be at most ${MAX_CATEGORY} characters`);
  }

  const amount = typeof body.amount === 'string' ? body.amount.trim() : '';
  if (amount === '') {
    problems.push('amount is required');
  } else if (!MONEY_PATTERN.test(amount) || Number(amount) <= 0) {
    problems.push('amount must be a positive amount with at most two decimal places');
  }

  const method = typeof body.method === 'string' ? body.method.trim() : '';
  if (!METHODS.includes(method as 'CASH' | 'CARD')) {
    problems.push(`method must be one of ${METHODS.join(', ')}`);
  }

  let spentOn: string | undefined;
  if (body.spentOn !== undefined && body.spentOn !== null && body.spentOn !== '') {
    const text = typeof body.spentOn === 'string' ? body.spentOn.trim() : '';
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(text) ||
      Number.isNaN(new Date(`${text}T00:00:00Z`).getTime())
    ) {
      problems.push('spentOn must be a calendar date like 2026-12-30');
    } else {
      spentOn = text;
    }
  }

  const rawNote = typeof body.note === 'string' ? body.note.trim() : '';
  if (rawNote.length > MAX_NOTE) {
    problems.push(`note must be at most ${MAX_NOTE} characters`);
  }

  if (problems.length > 0) {
    throw new BadRequestException(problems);
  }

  const parsed: CreateExpenseInput = {
    category,
    amount,
    method: method as 'CASH' | 'CARD',
  };
  if (spentOn !== undefined) {
    parsed.spentOn = spentOn;
  }
  if (rawNote !== '') {
    parsed.note = rawNote;
  }
  return parsed;
}
