import { BadRequestException } from '@nestjs/common';
import { parseCashCount } from '../../src/reports/cash-count.dto';

function messagesOf(fn: () => unknown): string[] {
  try {
    fn();
    throw new Error('expected a rejection');
  } catch (error) {
    return ((error as BadRequestException).getResponse() as { message: string[] }).message;
  }
}

describe('parseCashCount', () => {
  it('accepts a counted amount and an optional note', () => {
    const parsed = parseCashCount({ countedAmount: '170.00', note: 'ten short' });

    expect(parsed).toEqual({ countedAmount: '170.00', note: 'ten short' });
  });

  it('accepts zero, because an empty drawer is a count', () => {
    expect(parseCashCount({ countedAmount: '0' }).countedAmount).toBe('0');
  });

  it('refuses a count that is not an amount', () => {
    expect(messagesOf(() => parseCashCount({ countedAmount: 'lots' }))).toContain(
      'countedAmount must be an amount with at most two decimal places',
    );
    expect(messagesOf(() => parseCashCount({}))).toContain('countedAmount is required');
  });

  it('refuses a date that is not a day', () => {
    expect(
      messagesOf(() => parseCashCount({ countedAmount: '10.00', date: '25-12-2026' })),
    ).toContain('date must be a calendar date like 2026-12-25');
  });
});
