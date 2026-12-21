import { BadRequestException } from '@nestjs/common';
import { parseAdjustStock, parseReceiveStock, parseTransferStock } from '../../src/stock/stock.dto';

const PRODUCT = '11111111-1111-7111-8111-111111111111';

function messagesOf(fn: () => unknown): string[] {
  try {
    fn();
    throw new Error('expected a rejection');
  } catch (error) {
    return ((error as BadRequestException).getResponse() as { message: string[] }).message;
  }
}

describe('parseReceiveStock', () => {
  it('accepts a minimal receipt', () => {
    expect(parseReceiveStock({ productId: PRODUCT, quantity: '12.500' })).toEqual({
      productId: PRODUCT,
      quantity: '12.500',
    });
  });

  it('accepts a batch and an expiry date', () => {
    expect(
      parseReceiveStock({
        productId: PRODUCT,
        quantity: '1',
        batchNumber: ' B-1 ',
        expiryDate: '2027-06-30',
      }),
    ).toEqual({ productId: PRODUCT, quantity: '1', batchNumber: 'B-1', expiryDate: '2027-06-30' });
  });

  it('refuses a zero or negative quantity', () => {
    expect(messagesOf(() => parseReceiveStock({ productId: PRODUCT, quantity: '0' }))).toContain(
      'quantity must be a positive amount with at most three decimal places',
    );
    expect(messagesOf(() => parseReceiveStock({ productId: PRODUCT, quantity: '-5' }))).toContain(
      'quantity must be a positive amount with at most three decimal places',
    );
  });

  it('refuses more than three decimal places', () => {
    expect(
      messagesOf(() => parseReceiveStock({ productId: PRODUCT, quantity: '1.0001' })),
    ).toContain('quantity must be a positive amount with at most three decimal places');
  });

  it('refuses a product id that is not a UUID', () => {
    expect(messagesOf(() => parseReceiveStock({ productId: 'p1', quantity: '1' }))).toContain(
      'productId must be a UUID',
    );
  });

  it('refuses a malformed expiry date', () => {
    expect(
      messagesOf(() =>
        parseReceiveStock({ productId: PRODUCT, quantity: '1', expiryDate: '30-06-2027' }),
      ),
    ).toContain('expiryDate must be a date in YYYY-MM-DD form');
  });
});

describe('parseAdjustStock', () => {
  it('accepts a negative delta with a reason', () => {
    expect(
      parseAdjustStock({ productId: PRODUCT, quantityDelta: '-2.5', reason: 'DAMAGE' }),
    ).toEqual({ productId: PRODUCT, quantityDelta: '-2.5', reason: 'DAMAGE' });
  });

  it('refuses a zero delta', () => {
    expect(
      messagesOf(() =>
        parseAdjustStock({ productId: PRODUCT, quantityDelta: '0', reason: 'DAMAGE' }),
      ),
    ).toContain(
      'quantityDelta must be a non-zero amount with at most three decimal places, negative to reduce',
    );
  });

  it('refuses a reason the system does not use', () => {
    expect(
      messagesOf(() =>
        parseAdjustStock({ productId: PRODUCT, quantityDelta: '1', reason: 'SALE' }),
      ),
    ).toContain('reason must be one of ADJUSTMENT, DAMAGE, EXPIRY');
  });

  it('refuses a note that is too long', () => {
    expect(
      messagesOf(() =>
        parseAdjustStock({
          productId: PRODUCT,
          quantityDelta: '1',
          reason: 'ADJUSTMENT',
          note: 'x'.repeat(201),
        }),
      ),
    ).toContain('note must be at most 200 characters');
  });
});

describe('parseTransferStock', () => {
  const BRANCH = '22222222-2222-7222-8222-222222222222';

  it('accepts a transfer to another branch', () => {
    expect(parseTransferStock({ productId: PRODUCT, toBranchId: BRANCH, quantity: '2.5' })).toEqual(
      {
        productId: PRODUCT,
        toBranchId: BRANCH,
        quantity: '2.5',
      },
    );
  });

  it('requires a destination branch', () => {
    expect(messagesOf(() => parseTransferStock({ productId: PRODUCT, quantity: '1' }))).toContain(
      'toBranchId is required',
    );
  });

  it('refuses a zero quantity', () => {
    expect(
      messagesOf(() =>
        parseTransferStock({ productId: PRODUCT, toBranchId: BRANCH, quantity: '0' }),
      ),
    ).toContain('quantity must be a positive amount with at most three decimal places');
  });
});
