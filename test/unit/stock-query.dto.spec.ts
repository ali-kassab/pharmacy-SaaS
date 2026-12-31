import { BadRequestException } from '@nestjs/common';
import { parseMovementsQuery, parseReconciliationQuery } from '../../src/stock/stock-query.dto';

const PRODUCT = '11111111-1111-7111-8111-111111111111';

function messagesOf(fn: () => unknown): string[] {
  try {
    fn();
    throw new Error('expected a rejection');
  } catch (error) {
    return ((error as BadRequestException).getResponse() as { message: string[] }).message;
  }
}

describe('parseMovementsQuery', () => {
  it('defaults to a hundred movements and no filters', () => {
    expect(parseMovementsQuery({})).toEqual({ limit: 100 });
  });

  it('reads a product filter', () => {
    expect(parseMovementsQuery({ productId: PRODUCT })).toEqual({ limit: 100, productId: PRODUCT });
  });

  it('reads a Cairo day window', () => {
    const parsed = parseMovementsQuery({ from: '2026-12-22', to: '2026-12-22' });

    expect(parsed.from?.toISOString()).toBe('2026-12-21T22:00:00.000Z');
    expect(parsed.until?.toISOString()).toBe('2026-12-22T22:00:00.000Z');
  });

  it('refuses a product id that is not a UUID', () => {
    expect(messagesOf(() => parseMovementsQuery({ productId: 'panadol' }))).toContain(
      'productId must be a UUID',
    );
  });

  it('refuses a limit outside the range', () => {
    expect(messagesOf(() => parseMovementsQuery({ limit: '501' }))).toContain(
      'limit must be a whole number between 1 and 500',
    );
    expect(parseMovementsQuery({ limit: '500' }).limit).toBe(500);
  });

  it('refuses a window that runs backwards', () => {
    expect(
      messagesOf(() => parseMovementsQuery({ from: '2026-12-23', to: '2026-12-22' })),
    ).toContain('from must not be later than to');
  });
});

describe('parseReconciliationQuery', () => {
  it('defaults to a hundred rows', () => {
    expect(parseReconciliationQuery({})).toEqual({ limit: 100 });
  });

  it('reads a page size and refuses one outside the range', () => {
    expect(parseReconciliationQuery({ limit: '500' }).limit).toBe(500);
    expect(messagesOf(() => parseReconciliationQuery({ limit: '0' }))).toContain(
      'limit must be a whole number between 1 and 500',
    );
  });
});
