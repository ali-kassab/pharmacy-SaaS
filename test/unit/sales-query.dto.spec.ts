import { BadRequestException } from '@nestjs/common';
import { parseListSalesQuery, parseSalesWindow } from '../../src/sales/sales-query.dto';

function messagesOf(fn: () => unknown): string[] {
  try {
    fn();
    throw new Error('expected a rejection');
  } catch (error) {
    return ((error as BadRequestException).getResponse() as { message: string[] }).message;
  }
}

describe('parseListSalesQuery', () => {
  it('defaults to the newest fifty and no window', () => {
    expect(parseListSalesQuery({})).toEqual({ limit: 50 });
  });

  it('reads a limit', () => {
    expect(parseListSalesQuery({ limit: '10' })).toEqual({ limit: 10 });
  });

  it('refuses a limit of zero, a negative limit or one above the cap', () => {
    expect(messagesOf(() => parseListSalesQuery({ limit: '0' }))).toContain(
      'limit must be a whole number between 1 and 200',
    );
    expect(messagesOf(() => parseListSalesQuery({ limit: '201' }))).toContain(
      'limit must be a whole number between 1 and 200',
    );
    expect(messagesOf(() => parseListSalesQuery({ limit: 'ten' }))).toContain(
      'limit must be a whole number between 1 and 200',
    );
  });

  it('reads a plain date as the whole Cairo day', () => {
    const parsed = parseListSalesQuery({ from: '2026-12-21', to: '2026-12-21' });

    // Cairo is UTC+2 in December, so the day runs from 22:00 the evening before to 22:00 that day.
    expect(parsed.from?.toISOString()).toBe('2026-12-20T22:00:00.000Z');
    expect(parsed.until?.toISOString()).toBe('2026-12-21T22:00:00.000Z');
  });

  it('takes a full timestamp exactly and includes its instant', () => {
    const parsed = parseListSalesQuery({
      from: '2026-12-21T09:00:00+02:00',
      to: '2026-12-21T17:30:00+02:00',
    });

    expect(parsed.from?.toISOString()).toBe('2026-12-21T07:00:00.000Z');
    expect(parsed.until?.toISOString()).toBe('2026-12-21T15:30:00.001Z');
  });

  it('accepts a single bound', () => {
    expect(parseListSalesQuery({ from: '2026-12-21' }).until).toBeUndefined();
    expect(parseListSalesQuery({ to: '2026-12-21' }).from).toBeUndefined();
  });

  it('refuses a window that runs backwards', () => {
    expect(
      messagesOf(() => parseListSalesQuery({ from: '2026-12-22', to: '2026-12-21' })),
    ).toContain('from must not be later than to');
  });

  it('refuses a date that does not exist', () => {
    expect(messagesOf(() => parseListSalesQuery({ from: '2026-02-31' }))).toContain(
      'from must be a real calendar date',
    );
  });

  it('refuses a timestamp with no offset, because its zone would be a guess', () => {
    expect(messagesOf(() => parseListSalesQuery({ from: '2026-12-21T09:00:00' }))).toContain(
      'from must be a date (YYYY-MM-DD, read as a Africa/Cairo day) or an ISO 8601 timestamp with an offset',
    );
  });

  it('refuses free text', () => {
    expect(messagesOf(() => parseListSalesQuery({ to: 'yesterday' }))).toHaveLength(1);
  });

  describe('parseSalesWindow', () => {
    it('reads the same window without a page size', () => {
      expect(parseSalesWindow({ from: '2026-12-21', to: '2026-12-21' })).toEqual({
        from: new Date('2026-12-20T22:00:00.000Z'),
        until: new Date('2026-12-21T22:00:00.000Z'),
      });
    });

    it('ignores a limit, which belongs to the list', () => {
      expect(parseSalesWindow({ limit: '0' })).toEqual({});
    });

    it('refuses a window that runs backwards', () => {
      expect(
        messagesOf(() => parseSalesWindow({ from: '2026-12-22', to: '2026-12-21' })),
      ).toContain('from must not be later than to');
    });
  });
});
