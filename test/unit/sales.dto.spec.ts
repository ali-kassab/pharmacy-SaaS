import { BadRequestException } from '@nestjs/common';
import { parseCreateSale, parseRecordPayments } from '../../src/sales/sales.dto';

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

describe('parseCreateSale', () => {
  it('accepts one line with a quantity', () => {
    const parsed = parseCreateSale({ lines: [{ productId: PRODUCT, quantity: '2.500' }] });

    expect(parsed.lines).toEqual([{ productId: PRODUCT, quantity: '2.500' }]);
  });

  it('accepts several lines with a discount', () => {
    const parsed = parseCreateSale({
      lines: [
        { productId: PRODUCT, quantity: '1', discount: '0.50' },
        { productId: OTHER, quantity: '3.25' },
      ],
      note: 'walk-in',
    });

    expect(parsed.lines).toHaveLength(2);
    expect(parsed.lines[0].discount).toBe('0.50');
    expect(parsed.note).toBe('walk-in');
  });

  it('ignores a price sent by the client', () => {
    const parsed = parseCreateSale({
      lines: [{ productId: PRODUCT, quantity: '1', unitPrice: '0.0100', lineTotal: '0.01' }],
    });

    expect(parsed.lines[0]).not.toHaveProperty('unitPrice');
    expect(parsed.lines[0]).not.toHaveProperty('lineTotal');
  });

  it('refuses a sale with no lines', () => {
    expect(messagesOf(() => parseCreateSale({ lines: [] }))).toContain(
      'lines must contain at least one line',
    );
    expect(messagesOf(() => parseCreateSale({}))).toContain(
      'lines is required and must be an array',
    );
  });

  it('refuses a line without a product', () => {
    expect(messagesOf(() => parseCreateSale({ lines: [{ quantity: '1' }] }))).toContain(
      'lines[0].productId is required',
    );
  });

  it('refuses a product id that is not a UUID', () => {
    expect(
      messagesOf(() => parseCreateSale({ lines: [{ productId: 'abc', quantity: '1' }] })),
    ).toContain('lines[0].productId must be a UUID');
  });

  it('refuses a zero or negative quantity', () => {
    expect(
      messagesOf(() => parseCreateSale({ lines: [{ productId: PRODUCT, quantity: '0' }] })),
    ).toContain('lines[0].quantity must be a positive amount with at most three decimal places');
    expect(
      messagesOf(() => parseCreateSale({ lines: [{ productId: PRODUCT, quantity: '-2' }] })),
    ).toContain('lines[0].quantity must be a positive amount with at most three decimal places');
  });

  it('refuses a quantity with more than three decimal places', () => {
    expect(
      messagesOf(() => parseCreateSale({ lines: [{ productId: PRODUCT, quantity: '1.2345' }] })),
    ).toContain('lines[0].quantity must be a positive amount with at most three decimal places');
  });

  it('refuses a discount with more than two decimal places', () => {
    expect(
      messagesOf(() =>
        parseCreateSale({ lines: [{ productId: PRODUCT, quantity: '1', discount: '0.125' }] }),
      ),
    ).toContain('lines[0].discount must be a non-negative amount with at most two decimal places');
  });

  it('refuses the same product twice instead of guessing which line wins', () => {
    expect(
      messagesOf(() =>
        parseCreateSale({
          lines: [
            { productId: PRODUCT, quantity: '1' },
            { productId: PRODUCT, quantity: '2' },
          ],
        }),
      ),
    ).toContain(
      'lines[1].productId repeats a product already in this sale; send one line per product',
    );
  });

  it('collects every problem in one response', () => {
    const messages = messagesOf(() =>
      parseCreateSale({ lines: [{ productId: 'x', quantity: '0' }] }),
    );

    expect(messages).toHaveLength(2);
  });

  it('refuses more lines than a cart can hold', () => {
    const lines = Array.from({ length: 101 }, (_, index) => ({
      productId: `${String(index).padStart(8, '0')}-1111-7111-8111-111111111111`,
      quantity: '1',
    }));

    expect(messagesOf(() => parseCreateSale({ lines }))).toContain(
      'lines must contain at most 100 lines',
    );
  });

  it('accepts an optional customer', () => {
    const parsed = parseCreateSale({
      lines: [{ productId: PRODUCT, quantity: '1' }],
      customerId: OTHER,
    });

    expect(parsed.customerId).toBe(OTHER);
  });

  it('leaves the customer out for a walk-in sale', () => {
    const parsed = parseCreateSale({ lines: [{ productId: PRODUCT, quantity: '1' }] });

    expect(parsed.customerId).toBeUndefined();
  });

  it('refuses a customer id that is not a UUID', () => {
    expect(
      messagesOf(() =>
        parseCreateSale({ lines: [{ productId: PRODUCT, quantity: '1' }], customerId: 'mona' }),
      ),
    ).toContain('customerId must be a UUID');
  });

  it('keeps a batch the operator named on the line', () => {
    const parsed = parseCreateSale({
      lines: [{ productId: PRODUCT, quantity: '1', batchId: OTHER }],
    });

    expect(parsed.lines[0].batchId).toBe(OTHER);
  });

  it('leaves the batch out when the operator did not name one', () => {
    const parsed = parseCreateSale({ lines: [{ productId: PRODUCT, quantity: '1' }] });

    expect(parsed.lines[0]).not.toHaveProperty('batchId');
  });

  it('refuses a batch id that is not a UUID', () => {
    expect(
      messagesOf(() =>
        parseCreateSale({ lines: [{ productId: PRODUCT, quantity: '1', batchId: 'soon' }] }),
      ),
    ).toContain('lines[0].batchId must be a UUID');
  });

  it('keeps the tenders the counter sent', () => {
    const parsed = parseCreateSale({
      lines: [{ productId: PRODUCT, quantity: '1' }],
      payments: [
        { method: 'CASH', amount: '20.00' },
        { method: 'CARD', amount: '7.35' },
      ],
    });

    expect(parsed.payments).toEqual([
      { method: 'CASH', amount: '20.00' },
      { method: 'CARD', amount: '7.35' },
    ]);
  });

  it('leaves payments out when none were sent', () => {
    const parsed = parseCreateSale({ lines: [{ productId: PRODUCT, quantity: '1' }] });

    expect(parsed.payments).toBeUndefined();
  });

  it('refuses a payment method the counter does not have', () => {
    expect(
      messagesOf(() =>
        parseCreateSale({
          lines: [{ productId: PRODUCT, quantity: '1' }],
          payments: [{ method: 'CHEQUE', amount: '5.00' }],
        }),
      ),
    ).toContain('payments[0].method must be one of CASH, CARD');
  });

  it('refuses a tender of nothing and an empty list of tenders', () => {
    expect(
      messagesOf(() =>
        parseCreateSale({
          lines: [{ productId: PRODUCT, quantity: '1' }],
          payments: [{ method: 'CASH', amount: '0' }],
        }),
      ),
    ).toContain('payments[0].amount must be a positive amount with at most two decimal places');

    expect(
      messagesOf(() =>
        parseCreateSale({ lines: [{ productId: PRODUCT, quantity: '1' }], payments: [] }),
      ),
    ).toContain('payments must contain at least one tender, or be left out');
  });

  it('refuses more tenders than a counter would ever take', () => {
    expect(
      messagesOf(() =>
        parseCreateSale({
          lines: [{ productId: PRODUCT, quantity: '1' }],
          payments: [
            { method: 'CASH', amount: '1.00' },
            { method: 'CASH', amount: '1.00' },
            { method: 'CASH', amount: '1.00' },
            { method: 'CASH', amount: '1.00' },
            { method: 'CASH', amount: '1.00' },
          ],
        }),
      ),
    ).toContain('payments must contain at most 4 tenders');
  });

  it('reads a body that only records how a sale was paid', () => {
    const parsed = parseRecordPayments({
      payments: [{ method: 'CASH', amount: '12.00' }],
    });

    expect(parsed.payments).toEqual([{ method: 'CASH', amount: '12.00' }]);
  });

  it('refuses a body with no tenders at all', () => {
    expect(messagesOf(() => parseRecordPayments({}))).toContain('payments is required');
  });
});
