import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { requireDatabaseUrl } from './support/app-role';

/**
 * A supplier's statement through the API: invoices, credit notes and payments in date order with a running balance.
 *
 * The checks that matter are the running balance across the three kinds of record, that a window carries what came
 * before it into the opening balance, and that the statement is the pharmacy's alone.
 */
describe('supplier statement report (integration)', () => {
  let app: INestApplication;
  let owner: PrismaClient;

  const suffix = randomUUID().slice(0, 8);

  let tenantA: string;
  let tenantB: string;
  let memberOfA: string;
  let memberOfB: string;
  let branchA: string;
  let supplierA: string;
  let supplierB: string;
  let productA: string;

  beforeAll(async () => {
    owner = new PrismaClient({ datasourceUrl: requireDatabaseUrl() });

    tenantA = (
      await owner.businessTenant.create({
        data: { name: `Statement A ${suffix}`, slug: `statement-a-${suffix}` },
      })
    ).id;
    tenantB = (
      await owner.businessTenant.create({
        data: { name: `Statement B ${suffix}`, slug: `statement-b-${suffix}` },
      })
    ).id;
    memberOfA = (
      await owner.user.create({ data: { email: `stmt-a-${suffix}@example.test`, fullName: 'A' } })
    ).id;
    memberOfB = (
      await owner.user.create({ data: { email: `stmt-b-${suffix}@example.test`, fullName: 'B' } })
    ).id;

    await owner.membership.create({
      data: { tenantId: tenantA, userId: memberOfA, status: 'ACTIVE' },
    });
    await owner.membership.create({
      data: { tenantId: tenantB, userId: memberOfB, status: 'ACTIVE' },
    });

    branchA = (
      await owner.branch.create({ data: { tenantId: tenantA, name: 'Main', code: 'MAIN' } })
    ).id;
    supplierA = (
      await owner.supplier.create({ data: { tenantId: tenantA, name: `Nile ${suffix}` } })
    ).id;
    supplierB = (
      await owner.supplier.create({ data: { tenantId: tenantA, name: `Ibn Sina ${suffix}` } })
    ).id;
    productA = (
      await owner.product.create({
        data: { tenantId: tenantA, name: `Panadol ${suffix}`, unit: 'box', sellPrice: '27.3500' },
      })
    ).id;

    app = await NestFactory.create(AppModule, { logger: false });
    await app.init();
  });

  afterAll(async () => {
    const tenants = { in: [tenantA, tenantB] };
    await owner.auditLog.deleteMany({ where: { tenantId: tenants } });
    await owner.supplierPaymentAllocation.deleteMany({ where: { tenantId: tenants } });
    await owner.purchaseCreditNote.deleteMany({ where: { tenantId: tenants } });
    await owner.supplierPayment.deleteMany({ where: { tenantId: tenants } });
    await owner.purchaseInvoiceLine.deleteMany({ where: { tenantId: tenants } });
    await owner.purchaseInvoice.deleteMany({ where: { tenantId: tenants } });
    await owner.supplier.deleteMany({ where: { tenantId: tenants } });
    await owner.product.deleteMany({ where: { tenantId: tenants } });
    await owner.branch.deleteMany({ where: { tenantId: tenants } });
    await owner.membership.deleteMany({ where: { tenantId: tenants } });
    await owner.businessTenant.deleteMany({ where: { id: tenants } });
    await owner.user.deleteMany({ where: { id: { in: [memberOfA, memberOfB] } } });
    await app.close();
    await owner.$disconnect();
  });

  function call(path: string): request.Test {
    const agent = request(app.getHttpServer());
    const asB = path.startsWith('B:');
    const url = path.replace(/^B:/, '');
    return agent
      .get(url)
      .set('x-dev-user-id', asB ? memberOfB : memberOfA)
      .set('x-tenant-id', asB ? tenantB : tenantA);
  }

  async function post(path: string, body: object): Promise<request.Response> {
    return request(app.getHttpServer())
      .post(path)
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA)
      .send(body);
  }

  let invoiceOne: string;

  it('records two invoices, a credit and two payments to read back', async () => {
    const first = await post('/purchase-invoices', {
      branchId: branchA,
      supplierId: supplierA,
      invoiceNumber: `ST-1-${suffix}`,
      invoiceDate: '2026-11-20',
      lines: [{ productId: productA, quantity: '10.000', unitCost: '20.0000' }],
    });
    expect(first.status).toBe(201);
    invoiceOne = first.body.data.id;

    const second = await post('/purchase-invoices', {
      branchId: branchA,
      supplierId: supplierA,
      invoiceNumber: `ST-2-${suffix}`,
      invoiceDate: '2026-12-10',
      lines: [{ productId: productA, quantity: '5.000', unitCost: '20.0000' }],
    });
    expect(second.status).toBe(201);

    const credit = await post('/purchase-credit-notes', {
      supplierId: supplierA,
      purchaseInvoiceId: invoiceOne,
      creditNumber: `ST-CN-${suffix}`,
      issuedOn: '2026-12-05',
      amount: '30.00',
      reason: 'two boxes damaged',
    });
    expect(credit.status).toBe(201);

    const payment = await post('/supplier-payments', {
      supplierId: supplierA,
      purchaseInvoiceId: invoiceOne,
      amount: '150.00',
      paidOn: '2026-12-15',
      method: 'bank transfer',
      reference: `ST-TRF-${suffix}`,
    });
    expect(payment.status).toBe(201);

    // A payment with no invoice: the statement counts it on the day it moved, matched or not.
    const loose = await post('/supplier-payments', {
      supplierId: supplierA,
      amount: '20.00',
      paidOn: '2026-12-20',
      method: 'cash',
    });
    expect(loose.status).toBe(201);
  });

  it('lists the account in date order with a running balance', async () => {
    const response = await call(`/reports/suppliers/${supplierA}/statement`);

    expect(response.status).toBe(200);
    expect(response.body.data.supplierName).toBe(`Nile ${suffix}`);
    expect(response.body.data.openingBalance).toBe('0.00');
    expect(response.body.data.closingBalance).toBe('100.00');

    const entries = response.body.data.entries as {
      reference: string;
      kind: string;
      debit: string | null;
      credit: string | null;
      balance: string;
    }[];
    expect(entries.map((entry) => entry.reference)).toEqual([
      `ST-1-${suffix}`,
      `ST-CN-${suffix}`,
      `ST-2-${suffix}`,
      `ST-TRF-${suffix}`,
      'cash',
    ]);
    expect(entries.map((entry) => entry.balance)).toEqual([
      '200.00',
      '170.00',
      '270.00',
      '120.00',
      '100.00',
    ]);
    expect(entries[0]).toMatchObject({ kind: 'invoice', debit: '200.00', credit: null });
    expect(entries[1]).toMatchObject({
      kind: 'credit_note',
      credit: '30.00',
      description: 'two boxes damaged',
    });
    expect(entries[3]).toMatchObject({ kind: 'payment', credit: '150.00' });
  });

  it('carries what came before the window into the opening balance', async () => {
    const response = await call(
      `/reports/suppliers/${supplierA}/statement?from=2026-12-01&to=2026-12-31`,
    );

    expect(response.status).toBe(200);
    expect(response.body.data.openingBalance).toBe('200.00');
    expect(response.body.data.closingBalance).toBe('100.00');

    const entries = response.body.data.entries as { reference: string }[];
    expect(entries.map((entry) => entry.reference)).toEqual([
      `ST-CN-${suffix}`,
      `ST-2-${suffix}`,
      `ST-TRF-${suffix}`,
      'cash',
    ]);
  });

  it('keeps another supplier out of this statement', async () => {
    const response = await call(`/reports/suppliers/${supplierB}/statement`);

    expect(response.status).toBe(200);
    expect(response.body.data.entries).toEqual([]);
    expect(response.body.data.closingBalance).toBe('0.00');
  });

  it('refuses a supplier that is not in this pharmacy', async () => {
    const missing = await call(`/reports/suppliers/${randomUUID()}/statement`);
    expect(missing.status).toBe(404);

    const malformed = await call('/reports/suppliers/not-a-uuid/statement');
    expect(malformed.status).toBe(400);
    expect(malformed.body.message).toContain('id must be a UUID');
  });

  it('shows another pharmacy nothing', async () => {
    const response = await call(`B:/reports/suppliers/${supplierA}/statement`);

    expect(response.status).toBe(404);
  });
});
