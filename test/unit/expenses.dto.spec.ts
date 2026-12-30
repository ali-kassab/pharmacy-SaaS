import { BadRequestException } from '@nestjs/common';
import { parseCreateExpense } from '../../src/expenses/expenses.dto';

function messagesOf(fn: () => unknown): string[] {
  try {
    fn();
    throw new Error('expected a rejection');
  } catch (error) {
    return ((error as BadRequestException).getResponse() as { message: string[] }).message;
  }
}

describe('parseCreateExpense', () => {
  it('accepts an expense with a category, an amount and a method', () => {
    const parsed = parseCreateExpense({
      category: 'electricity',
      amount: '450.00',
      method: 'CASH',
    });

    expect(parsed).toEqual({ category: 'electricity', amount: '450.00', method: 'CASH' });
  });

  it('accepts a day and a note', () => {
    const parsed = parseCreateExpense({
      category: 'rent',
      amount: '6000.00',
      method: 'CARD',
      spentOn: '2026-12-01',
      note: 'December rent',
    });

    expect(parsed).toMatchObject({ spentOn: '2026-12-01', note: 'December rent' });
  });

  it('refuses an amount of nothing, a method that is not one the counter has, and no category', () => {
    expect(
      messagesOf(() => parseCreateExpense({ category: 'rent', amount: '0', method: 'CASH' })),
    ).toContain('amount must be a positive amount with at most two decimal places');

    expect(
      messagesOf(() => parseCreateExpense({ category: 'rent', amount: '10.00', method: 'CHEQUE' })),
    ).toContain('method must be one of CASH, CARD');

    expect(
      messagesOf(() => parseCreateExpense({ category: '', amount: '10.00', method: 'CASH' })),
    ).toContain('category is required and must be at least 2 characters');
  });

  it('refuses a day that is not one', () => {
    expect(
      messagesOf(() =>
        parseCreateExpense({
          category: 'rent',
          amount: '10.00',
          method: 'CASH',
          spentOn: '30-12-2026',
        }),
      ),
    ).toContain('spentOn must be a calendar date like 2026-12-30');
  });

  it('normalises a category so the list can group it', () => {
    const parsed = parseCreateExpense({
      category: '  Electricity   BILL ',
      amount: '10.00',
      method: 'CASH',
    });

    expect(parsed.category).toBe('electricity bill');
  });
});
