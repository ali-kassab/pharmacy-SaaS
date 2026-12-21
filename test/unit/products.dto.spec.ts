import { BadRequestException } from '@nestjs/common';
import { parseCreateProduct, parseUpdateProduct } from '../../src/products/products.dto';

function messagesOf(fn: () => unknown): string[] {
  try {
    fn();
    throw new Error('expected a rejection');
  } catch (error) {
    return ((error as BadRequestException).getResponse() as { message: string[] }).message;
  }
}

describe('parseCreateProduct', () => {
  it('accepts a minimal product and normalises the text fields', () => {
    expect(parseCreateProduct({ name: ' Panadol  ', unit: ' box ', sellPrice: '27.35' })).toEqual({
      name: 'Panadol',
      unit: 'box',
      sellPrice: '27.35',
    });
  });

  it('keeps four decimal places exactly as sent', () => {
    const product = parseCreateProduct({ name: 'A', unit: 'box', sellPrice: '3.0451' });
    expect(product.sellPrice).toBe('3.0451');
  });

  it('rejects a price with more than four decimals', () => {
    expect(
      messagesOf(() => parseCreateProduct({ name: 'A', unit: 'box', sellPrice: '3.04519' })),
    ).toContain('sellPrice must be a positive amount with at most four decimal places');
  });

  it('rejects a zero price', () => {
    expect(
      messagesOf(() => parseCreateProduct({ name: 'A', unit: 'box', sellPrice: '0' })),
    ).toContain('sellPrice must be greater than zero');
  });

  it('reports every missing field at once', () => {
    const messages = messagesOf(() => parseCreateProduct({}));
    expect(messages).toEqual(
      expect.arrayContaining(['name is required', 'unit is required', 'sellPrice is required']),
    );
  });

  it('rejects a medicineId that is not a UUID', () => {
    expect(
      messagesOf(() =>
        parseCreateProduct({ name: 'A', unit: 'box', sellPrice: '1', medicineId: 'med-1' }),
      ),
    ).toContain('medicineId must be a UUID or null');
  });
});

describe('parseUpdateProduct', () => {
  it('accepts a single field', () => {
    expect(parseUpdateProduct({ isActive: false })).toEqual({ isActive: false });
  });

  it('treats null barcode as clearing it', () => {
    expect(parseUpdateProduct({ barcode: null })).toEqual({ barcode: null });
  });

  it('refuses an empty body', () => {
    expect(() => parseUpdateProduct({})).toThrow(BadRequestException);
  });

  it('refuses a field a product does not have', () => {
    expect(messagesOf(() => parseUpdateProduct({ tenantId: 'x' }))).toContain(
      'tenantId is not a field of a product',
    );
  });

  it('refuses a non-boolean isActive', () => {
    expect(messagesOf(() => parseUpdateProduct({ isActive: 'yes' }))).toContain(
      'isActive must be true or false',
    );
  });
});
