import { BadRequestException } from '@nestjs/common';
import { parseCreateReturn } from '../../src/sales/sale-returns.dto';

const PRODUCT = '11111111-1111-7111-8111-111111111111';
const OTHER = '22222222-2222-7222-8222-222222222222';

function messagesOf(fn: () => unknown): string[] {
  try {
    fn();
    throw new Error('expected a rejection');
  } catch (error) {
    return ((error as BadRequestException).getResponse() as { message: string[] }).message;
  }
}

describe('parseCreateReturn', () => {
  it('accepts a return with a reason', () => {
    const parsed = parseCreateReturn({
      lines: [{ productId: PRODUCT, quantity: '1.000' }],
      reason: 'customer changed their mind',
    });

    expect(parsed).toEqual({
      lines: [{ productId: PRODUCT, quantity: '1.000' }],
      reason: 'customer changed their mind',
    });
  });

  it('keeps a refund method the operator named', () => {
    const parsed = parseCreateReturn({
      lines: [{ productId: PRODUCT, quantity: '1' }],
      reason: 'wrong box',
      refundMethod: 'CASH',
    });

    expect(parsed.refundMethod).toBe('CASH');
  });

  it('refuses a return without a reason, because the reason is the record', () => {
    expect(
      messagesOf(() => parseCreateReturn({ lines: [{ productId: PRODUCT, quantity: '1' }] })),
    ).toContain('reason is required and must be at least 3 characters');
  });

  it('refuses an empty return', () => {
    expect(messagesOf(() => parseCreateReturn({ lines: [], reason: 'wrong box' }))).toContain(
      'lines must contain at least one line',
    );
  });

  it('refuses the same product twice, a bad quantity and a bad method', () => {
    expect(
      messagesOf(() =>
        parseCreateReturn({
          lines: [
            { productId: PRODUCT, quantity: '1' },
            { productId: PRODUCT, quantity: '2' },
          ],
          reason: 'wrong box',
        }),
      ),
    ).toContain('lines[1].productId repeats a product already in this return');

    expect(
      messagesOf(() =>
        parseCreateReturn({ lines: [{ productId: OTHER, quantity: '0' }], reason: 'wrong box' }),
      ),
    ).toContain('lines[0].quantity must be a positive amount with at most three decimal places');

    expect(
      messagesOf(() =>
        parseCreateReturn({
          lines: [{ productId: PRODUCT, quantity: '1' }],
          reason: 'wrong box',
          refundMethod: 'CHEQUE',
        }),
      ),
    ).toContain('refundMethod must be one of CASH, CARD, STORE_CREDIT');
  });
});
