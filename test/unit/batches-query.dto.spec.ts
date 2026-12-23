import { BadRequestException } from '@nestjs/common';
import { parseBatchesQuery } from '../../src/stock/batches-query.dto';

const PRODUCT = '11111111-1111-7111-8111-111111111111';

function messagesOf(fn: () => unknown): string[] {
  try {
    fn();
    throw new Error('expected a rejection');
  } catch (error) {
    return ((error as BadRequestException).getResponse() as { message: string[] }).message;
  }
}

describe('parseBatchesQuery', () => {
  it('defaults to a hundred batches and no filters', () => {
    expect(parseBatchesQuery({})).toEqual({ limit: 100 });
  });

  it('reads an expiry cut-off as a plain calendar day', () => {
    const parsed = parseBatchesQuery({ expiring: '2026-12-31' });

    expect(parsed.expiringBy?.toISOString()).toBe('2026-12-31T00:00:00.000Z');
  });

  it('reads a product filter', () => {
    expect(parseBatchesQuery({ productId: PRODUCT })).toEqual({ limit: 100, productId: PRODUCT });
  });

  it('refuses an expiry date that does not exist', () => {
    expect(messagesOf(() => parseBatchesQuery({ expiring: '2026-02-31' }))).toContain(
      'expiring must be a real calendar date in YYYY-MM-DD form',
    );
  });

  it('refuses a timestamp where a date belongs', () => {
    expect(messagesOf(() => parseBatchesQuery({ expiring: '2026-12-31T10:00:00Z' }))).toContain(
      'expiring must be a real calendar date in YYYY-MM-DD form',
    );
  });

  it('refuses a malformed product and a limit outside the range', () => {
    expect(messagesOf(() => parseBatchesQuery({ productId: 'panadol' }))).toContain(
      'productId must be a UUID',
    );
    expect(messagesOf(() => parseBatchesQuery({ limit: '501' }))).toContain(
      'limit must be a whole number between 1 and 500',
    );
  });
});
