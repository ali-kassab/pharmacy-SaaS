import { BadRequestException } from '@nestjs/common';
import {
  parseCreatePurchaseOrder,
  parseListPurchaseOrdersQuery,
} from '../../src/purchase-orders/purchase-orders.dto';

const SUPPLIER = '33333333-3333-7333-8333-333333333333';
const PRODUCT = '44444444-4444-7444-8444-444444444444';
const OTHER = '55555555-5555-7555-8555-555555555555';

function messages(run: () => unknown): string[] {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(BadRequestException);
    const response = (error as BadRequestException).getResponse() as { message: string[] };
    return response.message;
  }
  throw new Error('expected the parser to refuse the input');
}

describe('purchase order validation', () => {
  it('accepts one line with a quantity and a cost', () => {
    expect(
      parseCreatePurchaseOrder({
        supplierId: SUPPLIER,
        lines: [{ productId: PRODUCT, quantity: '12.500', unitCost: '18.2750' }],
      }),
    ).toEqual({
      supplierId: SUPPLIER,
      lines: [{ productId: PRODUCT, quantity: '12.500', unitCost: '18.2750' }],
    });
  });

  it('keeps the note and the expected date', () => {
    const parsed = parseCreatePurchaseOrder({
      supplierId: SUPPLIER,
      lines: [{ productId: PRODUCT, quantity: '1', unitCost: '2' }],
      note: ' deliver to the back door ',
      expectedAt: '2026-12-30',
    });

    expect(parsed.note).toBe('deliver to the back door');
    expect(parsed.expectedAt?.toISOString()).toBe('2026-12-30T00:00:00.000Z');
  });

  it('refuses a date the calendar does not have', () => {
    expect(
      messages(() =>
        parseCreatePurchaseOrder({
          supplierId: SUPPLIER,
          lines: [{ productId: PRODUCT, quantity: '1', unitCost: '2' }],
          expectedAt: '2026-02-30',
        }),
      ),
    ).toContain('expectedAt must be a real date');
  });

  it('refuses a date that is not a plain date', () => {
    expect(
      messages(() =>
        parseCreatePurchaseOrder({
          supplierId: SUPPLIER,
          lines: [{ productId: PRODUCT, quantity: '1', unitCost: '2' }],
          expectedAt: '30/12/2026',
        }),
      ),
    ).toContain('expectedAt must be a date like 2026-12-30');
  });

  it('refuses a missing supplier', () => {
    expect(
      messages(() => parseCreatePurchaseOrder({ lines: [{ productId: PRODUCT, quantity: '1' }] })),
    ).toContain('supplierId is required');
  });

  it('refuses an order with no lines', () => {
    expect(messages(() => parseCreatePurchaseOrder({ supplierId: SUPPLIER, lines: [] }))).toContain(
      'lines must contain at least one line',
    );
    expect(messages(() => parseCreatePurchaseOrder({ supplierId: SUPPLIER }))).toContain(
      'lines is required and must be an array',
    );
  });

  it('refuses a zero or negative quantity and a cost with too many decimals', () => {
    expect(
      messages(() =>
        parseCreatePurchaseOrder({
          supplierId: SUPPLIER,
          lines: [{ productId: PRODUCT, quantity: '0', unitCost: '2' }],
        }),
      ),
    ).toContain('lines[0].quantity must be a positive amount with at most three decimal places');

    expect(
      messages(() =>
        parseCreatePurchaseOrder({
          supplierId: SUPPLIER,
          lines: [{ productId: PRODUCT, quantity: '1', unitCost: '2.12345' }],
        }),
      ),
    ).toContain('lines[0].unitCost must be a non-negative amount with at most four decimals');
  });

  it('refuses a missing cost', () => {
    expect(
      messages(() =>
        parseCreatePurchaseOrder({
          supplierId: SUPPLIER,
          lines: [{ productId: PRODUCT, quantity: '1' }],
        }),
      ),
    ).toContain('lines[0].unitCost is required');
  });

  it('refuses the same product twice in one order', () => {
    expect(
      messages(() =>
        parseCreatePurchaseOrder({
          supplierId: SUPPLIER,
          lines: [
            { productId: PRODUCT, quantity: '1', unitCost: '2' },
            { productId: PRODUCT, quantity: '2', unitCost: '3' },
          ],
        }),
      ),
    ).toContain(
      'lines[1].productId repeats a product already in this order; send one line per product',
    );
  });

  it('reports a bad product id and a bad line together', () => {
    const found = messages(() =>
      parseCreatePurchaseOrder({
        supplierId: SUPPLIER,
        lines: [{ productId: 'nope', quantity: '1', unitCost: '2' }, 'not an object'],
      }),
    );

    expect(found).toContain('lines[0].productId must be a UUID');
    expect(found).toContain('lines[1] must be an object');
  });

  it('refuses a body that is not an object', () => {
    expect(messages(() => parseCreatePurchaseOrder([]))).toContain('body must be an object');
  });

  it('accepts two different products', () => {
    const parsed = parseCreatePurchaseOrder({
      supplierId: SUPPLIER,
      lines: [
        { productId: PRODUCT, quantity: '1', unitCost: '2' },
        { productId: OTHER, quantity: '2', unitCost: '3' },
      ],
    });

    expect(parsed.lines).toHaveLength(2);
  });

  it('pages fifty orders by default and refuses a silly limit', () => {
    expect(parseListPurchaseOrdersQuery({})).toEqual({ limit: 50 });
    expect(parseListPurchaseOrdersQuery({ limit: '10' })).toEqual({ limit: 10 });
    expect(messages(() => parseListPurchaseOrdersQuery({ limit: '0' }))).toContain(
      'limit must be a whole number between 1 and 200',
    );
    expect(messages(() => parseListPurchaseOrdersQuery({ limit: 'abc' }))).toContain(
      'limit must be a whole number between 1 and 200',
    );
  });
});
