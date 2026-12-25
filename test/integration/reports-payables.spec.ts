import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { requireDatabaseUrl } from './support/app-role';

/**
 * What the pharmacy owes each supplier, through the API.
 *
 * The reading adds up three tables that each know only their own part: invoices, payments and credit notes. The
 * test that matters is that the three are subtracted correctly and that the figure stays inside the pharmacy.
 */
describe('supplier payables report (integration)', () => {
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
  let supplierIdle: string;
  let productA: string;

  beforeAll(async () => {
    owner = new PrismaClient({ datasourceUrl: requireDatabaseUrl() });

    tenantA = (
      await owner.businessTenant.create({
        data: { name: `Payables A ${suffix}`, slug: `payables-a-${suffix}` },
      })
    ).id;
    tenantB = (
      await owner.businessTenant.create({
        data: { name: `Payables B ${suffix}`, slug: `payables-b-${suffix}` },
      })
    ).id;
    memberOfA = (
      await owner.user.create({
        data: { email: `payables-a-${suffix}@example.test`, fullName: 'A' },
      })
    ).id;
    memberOfB = (
      await owner.user.create({
        data: { email: `payables-b-${suffix}@example.test`, fullName: 'B' },
      })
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
    supplierIdle = (
      await owner.supplier.create({ data: { tenantId: tenantA, name: `Idle ${suffix}` } })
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
    await owner.purchaseCreditNote.deleteMany({ where: { tenantId: tenants } });
    await owner.supplierPaymentAllocation.deleteMany({ where: { tenantId: tenants } });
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

  let invoiceA1: string;
  let invoiceA2: string;
  let invoiceB1: string;

  it('records the invoices, the payment and the credit to be added up', async () => {
    const first = await post('/purchase-invoices', {
      branchId: branchA,
      supplierId: supplierA,
      invoiceNumber: `INV-A1-${suffix}`,
      invoiceDate: '2026-12-20',
      lines: [{ productId: productA, quantity: '10.000', unitCost: '20.0000' }],
    });
    expect(first.status).toBe(201);
    invoiceA1 = first.body.data.id;

    const second = await post('/purchase-invoices', {
      branchId: branchA,
      supplierId: supplierA,
      invoiceNumber: `INV-A2-${suffix}`,
      invoiceDate: '2026-12-22',
      lines: [{ productId: productA, quantity: '5.000', unitCost: '20.0000' }],
    });
    expect(second.status).toBe(201);
    invoiceA2 = second.body.data.id;

    const third = await post('/purchase-invoices', {
      branchId: branchA,
      supplierId: supplierB,
      invoiceNumber: `INV-B1-${suffix}`,
      invoiceDate: '2026-12-22',
      lines: [{ productId: productA, quantity: '3.000', unitCost: '25.0000' }],
    });
    expect(third.status).toBe(201);
    invoiceB1 = third.body.data.id;

    const payment = await post('/supplier-payments', {
      supplierId: supplierA,
      purchaseInvoiceId: invoiceA1,
      amount: '150.00',
      paidOn: '2026-12-23',
      method: 'bank transfer',
    });
    expect(payment.status).toBe(201);

    const credit = await post('/purchase-credit-notes', {
      supplierId: supplierA,
      purchaseInvoiceId: invoiceA1,
      creditNumber: `CN-${suffix}`,
      issuedOn: '2026-12-23',
      amount: '50.00',
      reason: 'two boxes arrived damaged',
    });
    expect(credit.status).toBe(201);
  });

  it('adds up what each supplier is owed, most owed first', async () => {
    const response = await call('/reports/payables');

    expect(response.status).toBe(200);
    expect(response.body.data).toEqual([
      {
        supplierId: supplierA,
        supplierName: `Nile ${suffix}`,
        invoiceCount: 2,
        billed: '300.00',
        paid: '150.00',
        credited: '50.00',
        outstanding: '100.00',
      },
      {
        supplierId: supplierB,
        supplierName: `Ibn Sina ${suffix}`,
        invoiceCount: 1,
        billed: '75.00',
        paid: '0.00',
        credited: '0.00',
        outstanding: '75.00',
      },
    ]);
  });

  it('leaves out a supplier with no money recorded against them', async () => {
    const response = await call('/reports/payables');

    const ids = response.body.data.map((row: { supplierId: string }) => row.supplierId);
    expect(ids).not.toContain(supplierIdle);
  });

  it('reads one supplier when asked for one', async () => {
    const response = await call(`/reports/payables?supplierId=${supplierB}`);

    expect(response.status).toBe(200);
    expect(response.body.data).toHaveLength(1);
    expect(response.body.data[0]).toMatchObject({ supplierId: supplierB, outstanding: '75.00' });
  });

  it('refuses a supplier id that is not a UUID', async () => {
    const response = await call('/reports/payables?supplierId=not-a-uuid');

    expect(response.status).toBe(400);
    expect(response.body.message).toContain('supplierId must be a UUID');
  });

  it('shows another pharmacy nothing', async () => {
    const response = await call('B:/reports/payables');

    expect(response.status).toBe(200);
    expect(response.body.data).toEqual([]);
  });

  it('counts money that has not been allocated to an invoice as settling nothing', async () => {
    const overpay = await post('/supplier-payments', {
      supplierId: supplierB,
      purchaseInvoiceId: invoiceA2,
      amount: '1.00',
      paidOn: '2026-12-24',
      method: 'cash',
    });
    expect(overpay.status).toBe(409);

    const extra = await post('/supplier-payments', {
      supplierId: supplierB,
      amount: '100.00',
      paidOn: '2026-12-24',
      method: 'cash',
    });
    expect(extra.status).toBe(201);

    // The money has left, but nothing says what it settled, so the supplier still owes what the invoice says.
    const unallocated = await call(`/reports/payables?supplierId=${supplierB}`);
    expect(unallocated.body.data[0]).toMatchObject({
      billed: '75.00',
      paid: '0.00',
      outstanding: '75.00',
    });

    // An invoice cannot be settled beyond its own total, so the extra stays on the payment.
    const tooMuch = await request(app.getHttpServer())
      .post(`/supplier-payments/${extra.body.data.id}/allocations`)
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA)
      .send({ purchaseInvoiceId: invoiceB1, amount: '100.00' });
    expect(tooMuch.status).toBe(409);

    const allocation = await request(app.getHttpServer())
      .post(`/supplier-payments/${extra.body.data.id}/allocations`)
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA)
      .send({ purchaseInvoiceId: invoiceB1, amount: '75.00' });
    expect(allocation.status).toBe(201);

    // Settled in full, and the debt stops at zero rather than turning negative.
    const settled = await call(`/reports/payables?supplierId=${supplierB}`);
    expect(settled.body.data[0]).toMatchObject({
      billed: '75.00',
      paid: '75.00',
      outstanding: '0.00',
    });
  });
});
