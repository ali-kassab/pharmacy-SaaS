import { BadRequestException } from '@nestjs/common';
import { parseAuditQuery, parseEntityId, parseEntityType } from '../../src/audit/audit-query.dto';

function messagesOf(fn: () => unknown): string[] {
  try {
    fn();
    throw new Error('expected a rejection');
  } catch (error) {
    return ((error as BadRequestException).getResponse() as { message: string[] }).message;
  }
}

describe('audit query parsing', () => {
  it('accepts a plain entity type', () => {
    expect(parseEntityType('product')).toBe('product');
    expect(parseEntityType('customer_consent')).toBe('customer_consent');
  });

  it('refuses an entity type with capitals, spaces or a leading digit', () => {
    expect(messagesOf(() => parseEntityType('Product'))).toHaveLength(1);
    expect(messagesOf(() => parseEntityType('sale line'))).toHaveLength(1);
    expect(messagesOf(() => parseEntityType('1sale'))).toHaveLength(1);
  });

  it('accepts a UUID entity id', () => {
    const id = '11111111-1111-7111-8111-111111111111';
    expect(parseEntityId(id)).toBe(id);
  });

  it('refuses an empty or space-bearing id', () => {
    expect(messagesOf(() => parseEntityId(''))).toHaveLength(1);
    expect(messagesOf(() => parseEntityId('a b'))).toHaveLength(1);
  });

  it('defaults the limit to fifty and refuses a bad one', () => {
    expect(parseAuditQuery({})).toEqual({ limit: 50 });
    expect(parseAuditQuery({ limit: '10' })).toEqual({ limit: 10 });
    expect(messagesOf(() => parseAuditQuery({ limit: '0' }))).toContain(
      'limit must be a whole number between 1 and 200',
    );
    expect(messagesOf(() => parseAuditQuery({ limit: '201' }))).toContain(
      'limit must be a whole number between 1 and 200',
    );
  });
});
