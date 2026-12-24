import { BadRequestException } from '@nestjs/common';
import { parseCreateSupplierPayment } from '../../src/supplier-payments/supplier-payments.dto';

const SUPPLIER = '33333333-3333-7333-8333-333333333333';
const INVOICE = '99999999-9999-7999-8999-999999999999';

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

const base = { supplierId: SUPPLIER, amount: '228.44', paidOn: '2026-12-24', method: 'cash' };

describe('supplier payment validation', () => {
  it('accepts a payment with a method and a reference', () => {
    const parsed = parseCreateSupplierPayment({
      ...base,
      purchaseInvoiceId: INVOICE,
      method: ' bank transfer ',
      reference: ' TRF-778 ',
      note: ' paid in full ',
    });

    expect(parsed).toMatchObject({
      supplierId: SUPPLIER,
      purchaseInvoiceId: INVOICE,
      amount: '228.44',
      method: 'bank transfer',
      reference: 'TRF-778',
      note: 'paid in full',
    });
    expect(parsed.paidOn.toISOString()).toBe('2026-12-24T00:00:00.000Z');
  });

  it('accepts a payment that settles no particular invoice', () => {
    expect(parseCreateSupplierPayment(base).purchaseInvoiceId).toBeUndefined();
  });

  it('refuses a payment of nothing and a negative one', () => {
    expect(messages(() => parseCreateSupplierPayment({ ...base, amount: '0.00' }))).toContain(
      'amount must be greater than zero',
    );
    expect(messages(() => parseCreateSupplierPayment({ ...base, amount: '-5.00' }))).toContain(
      'amount must be an amount with at most two decimals',
    );
  });

  it('refuses an amount with more than two decimals and a missing one', () => {
    expect(messages(() => parseCreateSupplierPayment({ ...base, amount: '1.234' }))).toContain(
      'amount must be an amount with at most two decimals',
    );
    expect(messages(() => parseCreateSupplierPayment({ ...base, amount: '' }))).toContain(
      'amount is required',
    );
  });

  it('refuses a missing method and a method that is too long', () => {
    expect(messages(() => parseCreateSupplierPayment({ ...base, method: ' ' }))).toContain(
      'method is required',
    );
    expect(
      messages(() => parseCreateSupplierPayment({ ...base, method: 'x'.repeat(41) })),
    ).toContain('method must be at most 40 characters');
  });

  it('refuses a missing or impossible paid date', () => {
    expect(messages(() => parseCreateSupplierPayment({ ...base, paidOn: undefined }))).toContain(
      'paidOn is required',
    );
    expect(messages(() => parseCreateSupplierPayment({ ...base, paidOn: '2026-02-30' }))).toContain(
      'paidOn must be a real date',
    );
  });

  it('refuses a missing supplier and a bad invoice id', () => {
    expect(
      messages(() => parseCreateSupplierPayment({ ...base, supplierId: undefined })),
    ).toContain('supplierId is required');
    expect(
      messages(() => parseCreateSupplierPayment({ ...base, purchaseInvoiceId: 'not-a-uuid' })),
    ).toContain('purchaseInvoiceId must be a UUID');
  });
});
