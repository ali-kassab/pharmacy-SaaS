import { BadRequestException } from '@nestjs/common';
import { parseCreateStockTake } from '../../src/stock/stock-takes.dto';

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

describe('parseCreateStockTake', () => {
  it('accepts a count with a counted quantity', () => {
    const parsed = parseCreateStockTake({
      lines: [{ productId: PRODUCT, countedQuantity: '4.000' }],
    });

    expect(parsed.lines).toEqual([{ productId: PRODUCT, countedQuantity: '4.000' }]);
  });

  it('accepts a count of zero, because an empty shelf is a count', () => {
    const parsed = parseCreateStockTake({
      lines: [{ productId: PRODUCT, countedQuantity: '0' }],
      day: '2026-12-30',
      note: 'shelf emptied',
    });

    expect(parsed.lines[0].countedQuantity).toBe('0');
    expect(parsed.day).toBe('2026-12-30');
    expect(parsed.note).toBe('shelf emptied');
  });

  it('refuses a negative count and a bad quantity', () => {
    expect(
      messagesOf(() =>
        parseCreateStockTake({ lines: [{ productId: PRODUCT, countedQuantity: '-1' }] }),
      ),
    ).toContain('lines[0].countedQuantity must be a quantity with at most three decimal places');
  });

  it('refuses the same product twice and an empty count', () => {
    expect(
      messagesOf(() =>
        parseCreateStockTake({
          lines: [
            { productId: PRODUCT, countedQuantity: '1' },
            { productId: PRODUCT, countedQuantity: '2' },
          ],
        }),
      ),
    ).toContain('lines[1].productId repeats a product already counted');

    expect(messagesOf(() => parseCreateStockTake({ lines: [] }))).toContain(
      'lines must contain at least one line',
    );

    expect(
      messagesOf(() =>
        parseCreateStockTake({
          lines: [{ productId: OTHER, countedQuantity: '1' }],
          day: '30-12-2026',
        }),
      ),
    ).toContain('day must be a calendar date like 2026-12-30');
  });

  it('keeps the batch a line names, and refuses one that is not a UUID', () => {
    const parsed = parseCreateStockTake({
      lines: [{ productId: PRODUCT, batchId: OTHER, countedQuantity: '2' }],
    });

    expect(parsed.lines[0]).toEqual({ productId: PRODUCT, batchId: OTHER, countedQuantity: '2' });

    expect(
      messagesOf(() =>
        parseCreateStockTake({
          lines: [{ productId: PRODUCT, batchId: 'the old one', countedQuantity: '2' }],
        }),
      ),
    ).toContain('lines[0].batchId must be a UUID');
  });
});
