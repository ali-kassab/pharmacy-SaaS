import { BadRequestException } from '@nestjs/common';
import { parseCreateStockTake } from '../../src/stock/stock-takes.dto';

const PRODUCT = '11111111-1111-7111-8111-111111111111';
const OTHER = '22222222-2222-7222-8222-222222222222';
const BATCH_ONE = '33333333-3333-7333-8333-333333333333';
const BATCH_TWO = '44444444-4444-7444-8444-444444444444';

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

  it('refuses a product counted as a whole and by one of its batches, in either order', () => {
    expect(
      messagesOf(() =>
        parseCreateStockTake({
          lines: [
            { productId: PRODUCT, countedQuantity: '10' },
            { productId: PRODUCT, batchId: BATCH_ONE, countedQuantity: '2' },
          ],
        }),
      ),
    ).toContain(
      'lines[1].batchId counts a batch of a product already counted as a whole; count the product or its batches, never both',
    );

    expect(
      messagesOf(() =>
        parseCreateStockTake({
          lines: [
            { productId: PRODUCT, batchId: BATCH_ONE, countedQuantity: '2' },
            { productId: PRODUCT, countedQuantity: '10' },
          ],
        }),
      ),
    ).toContain(
      'lines[1].productId counts a product whose batches are already counted; count the product or its batches, never both',
    );
  });

  it('counts several batches of one product as separate lines, and refuses the same batch twice', () => {
    const parsed = parseCreateStockTake({
      lines: [
        { productId: PRODUCT, batchId: BATCH_ONE, countedQuantity: '2' },
        { productId: PRODUCT, batchId: BATCH_TWO, countedQuantity: '3' },
        { productId: OTHER, countedQuantity: '4' },
      ],
    });

    expect(parsed.lines).toEqual([
      { productId: PRODUCT, batchId: BATCH_ONE, countedQuantity: '2' },
      { productId: PRODUCT, batchId: BATCH_TWO, countedQuantity: '3' },
      { productId: OTHER, countedQuantity: '4' },
    ]);

    expect(
      messagesOf(() =>
        parseCreateStockTake({
          lines: [
            { productId: PRODUCT, batchId: BATCH_ONE, countedQuantity: '2' },
            { productId: PRODUCT, batchId: BATCH_ONE, countedQuantity: '3' },
          ],
        }),
      ),
    ).toContain('lines[1].batchId repeats a batch already counted');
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
