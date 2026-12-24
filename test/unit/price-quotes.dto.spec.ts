import { BadRequestException } from '@nestjs/common';
import {
  parseCreatePriceQuote,
  parseListPriceQuotesQuery,
  parseUpdatePriceQuote,
} from '../../src/price-quotes/price-quotes.dto';

const SUPPLIER = '33333333-3333-7333-8333-333333333333';
const PRODUCT = '44444444-4444-7444-8444-444444444444';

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

describe('price quote validation', () => {
  it('accepts a complete quote', () => {
    const parsed = parseCreatePriceQuote({
      supplierId: SUPPLIER,
      productId: PRODUCT,
      unitCost: '18.2750',
      quotedOn: '2026-12-24',
    });

    expect(parsed).toEqual({
      supplierId: SUPPLIER,
      productId: PRODUCT,
      unitCost: '18.2750',
      quotedOn: new Date('2026-12-24T00:00:00.000Z'),
    });
  });

  it('keeps the validity date and the note', () => {
    const parsed = parseCreatePriceQuote({
      supplierId: SUPPLIER,
      productId: PRODUCT,
      unitCost: '18.2750',
      quotedOn: '2026-12-24',
      validUntil: '2027-01-31',
      note: ' holds until the end of January ',
    });

    expect(parsed.validUntil?.toISOString().slice(0, 10)).toBe('2027-01-31');
    expect(parsed.note).toBe('holds until the end of January');
  });

  it('refuses a validity date before the quote', () => {
    expect(
      messages(() =>
        parseCreatePriceQuote({
          supplierId: SUPPLIER,
          productId: PRODUCT,
          unitCost: '1.0000',
          quotedOn: '2026-12-24',
          validUntil: '2026-12-01',
        }),
      ),
    ).toContain('validUntil must be on or after quotedOn');
  });

  it('refuses a missing cost and a cost with five decimals', () => {
    expect(
      messages(() =>
        parseCreatePriceQuote({
          supplierId: SUPPLIER,
          productId: PRODUCT,
          quotedOn: '2026-12-24',
        }),
      ),
    ).toContain('unitCost is required');

    expect(
      messages(() =>
        parseCreatePriceQuote({
          supplierId: SUPPLIER,
          productId: PRODUCT,
          unitCost: '1.00001',
          quotedOn: '2026-12-24',
        }),
      ),
    ).toContain('unitCost must be a non-negative amount with at most four decimals');
  });

  it('refuses a missing quote date and one the calendar does not have', () => {
    expect(
      messages(() =>
        parseCreatePriceQuote({ supplierId: SUPPLIER, productId: PRODUCT, unitCost: '1.0000' }),
      ),
    ).toContain('quotedOn is required');

    expect(
      messages(() =>
        parseCreatePriceQuote({
          supplierId: SUPPLIER,
          productId: PRODUCT,
          unitCost: '1.0000',
          quotedOn: '2026-02-30',
        }),
      ),
    ).toContain('quotedOn must be a real date');
  });

  it('refuses a missing supplier or product', () => {
    expect(
      messages(() =>
        parseCreatePriceQuote({ productId: PRODUCT, unitCost: '1', quotedOn: '2026-12-24' }),
      ),
    ).toContain('supplierId is required');
    expect(
      messages(() =>
        parseCreatePriceQuote({ supplierId: SUPPLIER, unitCost: '1', quotedOn: '2026-12-24' }),
      ),
    ).toContain('productId is required');
  });

  it('clears the validity date on update', () => {
    expect(parseUpdatePriceQuote({ validUntil: null })).toEqual({ validUntil: null });
  });

  it('refuses an update with nothing in it', () => {
    expect(messages(() => parseUpdatePriceQuote({}))).toContain(
      'nothing to update: send unitCost, validUntil or note',
    );
  });

  it('reads the list filters and pages fifty by default', () => {
    expect(parseListPriceQuotesQuery({})).toEqual({ limit: 50 });
    expect(parseListPriceQuotesQuery({ productId: PRODUCT })).toEqual({
      productId: PRODUCT,
      limit: 50,
    });
    expect(messages(() => parseListPriceQuotesQuery({ supplierId: 'nope' }))).toContain(
      'supplierId must be a UUID',
    );
    expect(messages(() => parseListPriceQuotesQuery({ limit: '500' }))).toContain(
      'limit must be a whole number between 1 and 200',
    );
  });
});
