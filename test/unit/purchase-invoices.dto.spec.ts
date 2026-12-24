import { BadRequestException } from '@nestjs/common';
import { parseCreatePurchaseInvoice } from '../../src/purchase-invoices/purchase-invoices.dto';

const BRANCH = '66666666-6666-7666-8666-666666666666';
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

const base = {
  branchId: BRANCH,
  supplierId: SUPPLIER,
  invoiceNumber: 'INV-1042',
  invoiceDate: '2026-12-24',
  lines: [{ productId: PRODUCT, quantity: '12.500', unitCost: '18.2750' }],
};

describe('purchase invoice validation', () => {
  it('accepts a complete invoice', () => {
    const parsed = parseCreatePurchaseInvoice({
      ...base,
      dueDate: '2027-01-23',
      discountTotal: '8.44',
      taxTotal: '33.00',
      note: ' delivered in two crates ',
    });

    expect(parsed).toMatchObject({
      branchId: BRANCH,
      supplierId: SUPPLIER,
      invoiceNumber: 'INV-1042',
      discountTotal: '8.44',
      taxTotal: '33.00',
      note: 'delivered in two crates',
    });
    expect(parsed.invoiceDate.toISOString()).toBe('2026-12-24T00:00:00.000Z');
    expect(parsed.dueDate?.toISOString()).toBe('2027-01-23T00:00:00.000Z');
    expect(parsed.lines).toHaveLength(1);
  });

  it('refuses a due date before the invoice date', () => {
    expect(
      messages(() => parseCreatePurchaseInvoice({ ...base, dueDate: '2026-12-01' })),
    ).toContain('dueDate must be on or after invoiceDate');
  });

  it('refuses a missing invoice number and one that is too long', () => {
    expect(messages(() => parseCreatePurchaseInvoice({ ...base, invoiceNumber: '  ' }))).toContain(
      'invoiceNumber is required',
    );
    expect(
      messages(() => parseCreatePurchaseInvoice({ ...base, invoiceNumber: 'x'.repeat(61) })),
    ).toContain('invoiceNumber must be at most 60 characters');
  });

  it('refuses a missing invoice date and one the calendar does not have', () => {
    expect(
      messages(() => parseCreatePurchaseInvoice({ ...base, invoiceDate: undefined })),
    ).toContain('invoiceDate is required');
    expect(
      messages(() => parseCreatePurchaseInvoice({ ...base, invoiceDate: '2026-02-30' })),
    ).toContain('invoiceDate must be a real date');
  });

  it('refuses an invoice with no lines and a repeated product', () => {
    expect(messages(() => parseCreatePurchaseInvoice({ ...base, lines: [] }))).toContain(
      'lines must contain at least one line',
    );
    expect(
      messages(() =>
        parseCreatePurchaseInvoice({
          ...base,
          lines: [
            { productId: PRODUCT, quantity: '1', unitCost: '1' },
            { productId: PRODUCT, quantity: '2', unitCost: '2' },
          ],
        }),
      ),
    ).toContain(
      'lines[1].productId repeats a product already in this invoice; send one line per product',
    );
  });

  it('refuses a bad quantity, a bad cost and a bad discount', () => {
    expect(
      messages(() =>
        parseCreatePurchaseInvoice({
          ...base,
          lines: [{ productId: PRODUCT, quantity: '0', unitCost: '1' }],
        }),
      ),
    ).toContain('lines[0].quantity must be a positive amount with at most three decimal places');

    expect(
      messages(() =>
        parseCreatePurchaseInvoice({
          ...base,
          lines: [{ productId: PRODUCT, quantity: '1', unitCost: '1.12345' }],
        }),
      ),
    ).toContain('lines[0].unitCost must be a non-negative amount with at most four decimals');

    expect(
      messages(() => parseCreatePurchaseInvoice({ ...base, discountTotal: '8.444' })),
    ).toContain('discountTotal must be a non-negative amount with at most two decimals');
  });

  it('refuses a missing branch or supplier', () => {
    expect(messages(() => parseCreatePurchaseInvoice({ ...base, branchId: undefined }))).toContain(
      'branchId is required',
    );
    expect(
      messages(() => parseCreatePurchaseInvoice({ ...base, supplierId: 'not-a-uuid' })),
    ).toContain('supplierId must be a UUID');
  });

  it('accepts an optional link to the purchase order and two lines', () => {
    const parsed = parseCreatePurchaseInvoice({
      ...base,
      purchaseOrderId: '77777777-7777-7777-8777-777777777777',
      lines: [
        { productId: PRODUCT, quantity: '1', unitCost: '2' },
        { productId: OTHER, quantity: '2', unitCost: '3' },
      ],
    });

    expect(parsed.purchaseOrderId).toBe('77777777-7777-7777-8777-777777777777');
    expect(parsed.lines).toHaveLength(2);
  });
});
