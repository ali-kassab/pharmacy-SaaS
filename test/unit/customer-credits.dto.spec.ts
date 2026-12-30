import { BadRequestException } from '@nestjs/common';
import { parseCreateCredit } from '../../src/customers/customer-credits.dto';

const BRANCH = '11111111-1111-7111-8111-111111111111';

function messagesOf(fn: () => unknown): string[] {
  try {
    fn();
    throw new Error('expected a rejection');
  } catch (error) {
    return ((error as BadRequestException).getResponse() as { message: string[] }).message;
  }
}

describe('parseCreateCredit', () => {
  it('accepts a credit with a branch, an amount and a reason', () => {
    const parsed = parseCreateCredit({
      branchId: BRANCH,
      amount: '25.00',
      reason: 'returned without a receipt',
    });

    expect(parsed).toEqual({
      branchId: BRANCH,
      amount: '25.00',
      reason: 'returned without a receipt',
    });
  });

  it('refuses a credit of nothing', () => {
    expect(
      messagesOf(() => parseCreateCredit({ branchId: BRANCH, amount: '0', reason: 'goodwill' })),
    ).toContain('amount must be a positive amount with at most two decimal places');
  });

  it('refuses a credit without a reason', () => {
    expect(messagesOf(() => parseCreateCredit({ branchId: BRANCH, amount: '5.00' }))).toContain(
      'reason is required and must be at least 3 characters',
    );
  });

  it('refuses a branch that is not a UUID', () => {
    expect(
      messagesOf(() => parseCreateCredit({ branchId: 'main', amount: '5.00', reason: 'goodwill' })),
    ).toContain('branchId must be a UUID');
  });
});
