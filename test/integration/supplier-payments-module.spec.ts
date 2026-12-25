import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { requireDatabaseUrl } from './support/app-role';

/**
 * Supplier payments through the API: recorded against an invoice, read back, listed for a supplier, and kept
 * inside the pharmacy that owns them.
 *
 * The test that matters most is the supplier check: the database only knows the tenant, so nothing but this code
 * stops a payment settling another supplier's invoice. The second is what the invoice then says about what is
 * still owed.
 */
describe('supplier payments module (integration)', () => {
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
  let invoiceA: string;
  let paymentId: string;

  beforeAll(async () => {
    owner = new PrismaClient({ datasourceUrl: requireDatabaseUrl() });

    tenantA = (
      await owner.businessTenant.create({
        data: { name: `Payments API A ${suffix}`, slug: `payments-api-a-${suffix}` },
      })
    ).id;
    tenantB = (
      await owner.businessTenant.create({
        data: { name: `Payments API B ${suffix}`, slug: `payments-api-b-${suffix}` },
      })
    ).id;
    memberOfA = (
      await owner.user.create({ data: { email: `pay-a-${suffix}@example.test`, fullName: 'A' } })
    ).id;
    memberOfB = (
      await owner.user.create({ data: { email: `pay-b-${suffix}@example.test`, fullName: 'B' } })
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

  function call(method: 'get' | 'post', path: string, body?: object): request.Test {
    const agent = request(app.getHttpServer());
    const asB = path.startsWith('B:');
    const url = path.replace(/^B:/, '');
    const started = method === 'get' ? agent.get(url) : agent.post(url);
    const sent = started
      .set('x-dev-user-id', asB ? memberOfB : memberOfA)
      .set('x-tenant-id', asB ? tenantB : tenantA);
    return body === undefined ? sent : sent.send(body);
  }

  it('records an invoice to pay against', async () => {
    const response = await call('post', '/purchase-invoices', {
      branchId: branchA,
      supplierId: supplierA,
      invoiceNumber: `INV-${suffix}`,
      invoiceDate: '2026-12-24',
      lines: [{ productId: productA, quantity: '10.000', unitCost: '20.0000' }],
    });

    expect(response.status).toBe(201);
    expect(response.body.data.total).toBe('200.00');
    expect(response.body.data.paidTotal).toBe('0.00');
    expect(response.body.data.outstanding).toBe('200.00');
    invoiceA = response.body.data.id;
  });

  it('records a payment against it', async () => {
    const response = await call('post', '/supplier-payments', {
      supplierId: supplierA,
      purchaseInvoiceId: invoiceA,
      amount: '150.00',
      paidOn: '2026-12-24',
      method: 'bank transfer',
      reference: `TRF-${suffix}`,
      note: 'part payment',
    });

    expect(response.status).toBe(201);
    expect(response.body.data).toMatchObject({
      supplierId: supplierA,
      supplierName: `Nile ${suffix}`,
      invoiceNumber: `INV-${suffix}`,
      amount: '150.00',
      method: 'bank transfer',
      reference: `TRF-${suffix}`,
    });
    paymentId = response.body.data.id;
  });

  it('shows what the invoice still owes', async () => {
    const response = await call('get', `/purchase-invoices/${invoiceA}`);

    expect(response.status).toBe(200);
    expect(response.body.data.total).toBe('200.00');
    expect(response.body.data.paidTotal).toBe('150.00');
    expect(response.body.data.outstanding).toBe('50.00');
  });

  it('refuses a payment against another supplier invoice', async () => {
    const response = await call('post', '/supplier-payments', {
      supplierId: supplierB,
      purchaseInvoiceId: invoiceA,
      amount: '50.00',
      paidOn: '2026-12-24',
      method: 'cash',
    });

    expect(response.status).toBe(409);
    expect(response.body.message).toBe('The purchase invoice belongs to another supplier');
  });

  it('refuses a payment of nothing and one with no method', async () => {
    const nothing = await call('post', '/supplier-payments', {
      supplierId: supplierA,
      amount: '0.00',
      paidOn: '2026-12-24',
      method: 'cash',
    });
    expect(nothing.status).toBe(400);
    expect(nothing.body.message).toContain('amount must be greater than zero');

    const noMethod = await call('post', '/supplier-payments', {
      supplierId: supplierA,
      amount: '10.00',
      paidOn: '2026-12-24',
    });
    expect(noMethod.status).toBe(400);
    expect(noMethod.body.message).toContain('method is required');
  });

  it('lists a supplier payments newest first and filters by day', async () => {
    const older = await call('post', '/supplier-payments', {
      supplierId: supplierA,
      amount: '50.00',
      paidOn: '2026-12-20',
      method: 'cash',
    });
    expect(older.status).toBe(201);

    const all = await call('get', `/supplier-payments?supplierId=${supplierA}`);
    expect(all.status).toBe(200);
    expect(all.body.data.map((row: { amount: string }) => row.amount)).toEqual(['150.00', '50.00']);

    const window = await call(
      'get',
      `/supplier-payments?supplierId=${supplierA}&from=2026-12-24&to=2026-12-24`,
    );
    expect(window.status).toBe(200);
    expect(window.body.data).toHaveLength(1);
    expect(window.body.data[0].amount).toBe('150.00');
  });

  it('reads one payment back and refuses a malformed id', async () => {
    const read = await call('get', `/supplier-payments/${paymentId}`);
    expect(read.status).toBe(200);
    expect(read.body.data.amount).toBe('150.00');

    const malformed = await call('get', '/supplier-payments/not-a-uuid');
    expect(malformed.status).toBe(400);
    expect(malformed.body.message).toContain('id must be a UUID');
  });

  it('keeps another pharmacy from reading or listing our payments', async () => {
    const read = await call('get', `B:/supplier-payments/${paymentId}`);
    expect(read.status).toBe(404);

    const list = await call('get', 'B:/supplier-payments');
    expect(list.status).toBe(200);
    expect(list.body.data).toEqual([]);
  });

  it('records the payment in the audit log', async () => {
    const entries = await owner.auditLog.findMany({
      where: { tenantId: tenantA, action: 'supplier_payment.created' },
      orderBy: { createdAt: 'asc' },
    });

    expect(entries).toHaveLength(2);
    expect(entries[0].metadata).toEqual({
      supplierName: `Nile ${suffix}`,
      amount: '150.00',
      invoiceNumber: `INV-${suffix}`,
      method: 'bank transfer',
    });
  });
});
