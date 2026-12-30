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

  it('accepts a shift window inside the day', () => {
    const parsed = parseCashCount({ countedAmount: '40.00', from: '09:00', until: '17:00' });

    expect(parsed).toMatchObject({ from: '09:00', until: '17:00' });
  });

  it('refuses half a window, a window that ends before it starts, and a time that is not one', () => {
    expect(messagesOf(() => parseCashCount({ countedAmount: '10.00', from: '09:00' }))).toContain(
      'from and until must both be a time of day like 09:00',
    );
    expect(
      messagesOf(() => parseCashCount({ countedAmount: '10.00', from: '17:00', until: '09:00' })),
    ).toContain('until must be later than from');
    expect(
      messagesOf(() => parseCashCount({ countedAmount: '10.00', from: '9am', until: '17:00' })),
    ).toContain('from and until must both be a time of day like 09:00');
  });
});
