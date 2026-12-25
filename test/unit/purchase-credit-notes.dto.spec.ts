import { BadRequestException } from '@nestjs/common';
import { parseCreateCreditNote } from '../../src/purchase-credit-notes/purchase-credit-notes.dto';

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

const base = {
  supplierId: SUPPLIER,
  purchaseInvoiceId: INVOICE,
  creditNumber: 'CN-11',
  issuedOn: '2026-12-25',
  amount: '50.00',
  reason: 'damaged in transit',
};

describe('credit note validation', () => {
  it('accepts a complete credit note', () => {
    const parsed = parseCreateCreditNote(base);

    expect(parsed).toMatchObject({
      supplierId: SUPPLIER,
      purchaseInvoiceId: INVOICE,
      creditNumber: 'CN-11',
      amount: '50.00',
      reason: 'damaged in transit',
    });
    expect(parsed.issuedOn.toISOString()).toBe('2026-12-25T00:00:00.000Z');
  });

  it('requires a reason, because a correction without one cannot be audited', () => {
    expect(messages(() => parseCreateCreditNote({ ...base, reason: '  ' }))).toContain(
      'reason is required',
    );
  });

  it('refuses a credit of nothing and one with three decimals', () => {
    expect(messages(() => parseCreateCreditNote({ ...base, amount: '0.00' }))).toContain(
      'amount must be greater than zero',
    );
    expect(messages(() => parseCreateCreditNote({ ...base, amount: '1.234' }))).toContain(
      'amount must be an amount with at most two decimals',
    );
  });

  it('refuses a missing number and a missing invoice', () => {
    expect(messages(() => parseCreateCreditNote({ ...base, creditNumber: '' }))).toContain(
      'creditNumber is required',
    );
    expect(
      messages(() => parseCreateCreditNote({ ...base, purchaseInvoiceId: undefined })),
    ).toContain('purchaseInvoiceId is required');
  });

  it('refuses an impossible date', () => {
    expect(messages(() => parseCreateCreditNote({ ...base, issuedOn: '2026-02-30' }))).toContain(
      'issuedOn must be a real date',
    );
  });

  it('refuses a reason that is too long', () => {
    expect(messages(() => parseCreateCreditNote({ ...base, reason: 'x'.repeat(201) }))).toContain(
      'reason must be at most 200 characters',
    );
  });
});
