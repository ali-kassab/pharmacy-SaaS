import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { applicationRoleUrl, requireDatabaseUrl } from './support/app-role';

/**
 * Credit notes through the API: the record that corrects a supplier invoice, since an invoice is never edited.
 *
 * The checks that matter are the ceiling and the supplier. A credit cannot take an invoice below zero, and the
 * database only knows the tenant, so nothing but this code stops a credit correcting another supplier's invoice.
 * The last test is the one the whole task exists for: the invoice then shows less owed.
 */
describe('purchase credit notes module (integration)', () => {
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
  let creditId: string;

  beforeAll(async () => {
    owner = new PrismaClient({ datasourceUrl: requireDatabaseUrl() });

    tenantA = (
      await owner.businessTenant.create({
        data: { name: `Credit API A ${suffix}`, slug: `credit-api-a-${suffix}` },
      })
    ).id;
    tenantB = (
      await owner.businessTenant.create({
        data: { name: `Credit API B ${suffix}`, slug: `credit-api-b-${suffix}` },
      })
    ).id;
    memberOfA = (
      await owner.user.create({ data: { email: `credit-a-${suffix}@example.test`, fullName: 'A' } })
    ).id;
    memberOfB = (
      await owner.user.create({ data: { email: `credit-b-${suffix}@example.test`, fullName: 'B' } })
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

  it('records an invoice to correct', async () => {
    const response = await call('post', '/purchase-invoices', {
      branchId: branchA,
      supplierId: supplierA,
      invoiceNumber: `INV-${suffix}`,
      invoiceDate: '2026-12-24',
      lines: [{ productId: productA, quantity: '10.000', unitCost: '20.0000' }],
    });

    expect(response.status).toBe(201);
    expect(response.body.data.total).toBe('200.00');
    invoiceA = response.body.data.id;
  });

  it('records a credit note against it', async () => {
    const response = await call('post', '/purchase-credit-notes', {
      supplierId: supplierA,
      purchaseInvoiceId: invoiceA,
      creditNumber: `CN-${suffix}`,
      issuedOn: '2026-12-24',
      amount: '50.00',
      reason: 'two boxes arrived damaged',
    });

    expect(response.status).toBe(201);
    expect(response.body.data).toMatchObject({
      supplierId: supplierA,
      supplierName: `Nile ${suffix}`,
      invoiceNumber: `INV-${suffix}`,
      creditNumber: `CN-${suffix}`,
      amount: '50.00',
      reason: 'two boxes arrived damaged',
    });
    creditId = response.body.data.id;
  });

  it('shows the invoice as credited, with less owed', async () => {
    const response = await call('get', `/purchase-invoices/${invoiceA}`);

    expect(response.status).toBe(200);
    expect(response.body.data.total).toBe('200.00');
    expect(response.body.data.paidTotal).toBe('0.00');
    expect(response.body.data.creditedTotal).toBe('50.00');
    expect(response.body.data.outstanding).toBe('150.00');
  });

  it('refuses a credit larger than what is left on the invoice', async () => {
    const response = await call('post', '/purchase-credit-notes', {
      supplierId: supplierA,
      purchaseInvoiceId: invoiceA,
      creditNumber: `CN-BIG-${suffix}`,
      issuedOn: '2026-12-24',
      amount: '200.00',
      reason: 'claim for the whole invoice',
    });

    expect(response.status).toBe(409);
    expect(response.body.message).toBe(
      `A credit of 200.00 is larger than the 150.00 left on invoice INV-${suffix}`,
    );
  });

  it('refuses a credit against another supplier invoice', async () => {
    const response = await call('post', '/purchase-credit-notes', {
      supplierId: supplierB,
      purchaseInvoiceId: invoiceA,
      creditNumber: `CN-OTHER-${suffix}`,
      issuedOn: '2026-12-24',
      amount: '10.00',
      reason: 'wrong supplier',
    });

    expect(response.status).toBe(409);
    expect(response.body.message).toBe('The purchase invoice belongs to another supplier');
  });

  it('refuses a supplier credit number already recorded', async () => {
    const response = await call('post', '/purchase-credit-notes', {
      supplierId: supplierA,
      purchaseInvoiceId: invoiceA,
      creditNumber: `CN-${suffix}`,
      issuedOn: '2026-12-24',
      amount: '10.00',
      reason: 'entered twice',
    });

    expect(response.status).toBe(409);
    expect(response.body.message).toBe(
      `Nile ${suffix} already has a credit note numbered CN-${suffix}`,
    );
  });

  it('refuses a credit of nothing, and one with no reason', async () => {
    const nothing = await call('post', '/purchase-credit-notes', {
      supplierId: supplierA,
      purchaseInvoiceId: invoiceA,
      creditNumber: `CN-ZERO-${suffix}`,
      issuedOn: '2026-12-24',
      amount: '0.00',
      reason: 'nothing at all',
    });
    expect(nothing.status).toBe(400);
    expect(nothing.body.message).toContain('amount must be greater than zero');

    const noReason = await call('post', '/purchase-credit-notes', {
      supplierId: supplierA,
      purchaseInvoiceId: invoiceA,
      creditNumber: `CN-NOREASON-${suffix}`,
      issuedOn: '2026-12-24',
      amount: '10.00',
    });
    expect(noReason.status).toBe(400);
    expect(noReason.body.message).toContain('reason is required');
  });

  it('lists a supplier credit notes newest issued day first and filters by day', async () => {
    const older = await call('post', '/purchase-credit-notes', {
      supplierId: supplierA,
      purchaseInvoiceId: invoiceA,
      creditNumber: `CN-OLD-${suffix}`,
      issuedOn: '2026-12-20',
      amount: '5.00',
      reason: 'short delivery',
    });
    expect(older.status).toBe(201);

    const all = await call('get', `/purchase-credit-notes?supplierId=${supplierA}`);
    expect(all.status).toBe(200);
    expect(all.body.data.map((row: { creditNumber: string }) => row.creditNumber)).toEqual([
      `CN-${suffix}`,
      `CN-OLD-${suffix}`,
    ]);

    const window = await call(
      'get',
      `/purchase-credit-notes?supplierId=${supplierA}&from=2026-12-24&to=2026-12-24`,
    );
    expect(window.status).toBe(200);
    expect(window.body.data).toHaveLength(1);
    expect(window.body.data[0].creditNumber).toBe(`CN-${suffix}`);
  });

  it('reads one credit note back and refuses a malformed id', async () => {
    const read = await call('get', `/purchase-credit-notes/${creditId}`);
    expect(read.status).toBe(200);
    expect(read.body.data.amount).toBe('50.00');
    expect(read.body.data.issuedOn).toBe('2026-12-24T00:00:00.000Z');

    const malformed = await call('get', '/purchase-credit-notes/not-a-uuid');
    expect(malformed.status).toBe(400);
    expect(malformed.body.message).toContain('id must be a UUID');
  });

  it('keeps another pharmacy from reading or listing our credit notes', async () => {
    const read = await call('get', `B:/purchase-credit-notes/${creditId}`);
    expect(read.status).toBe(404);

    const list = await call('get', 'B:/purchase-credit-notes');
    expect(list.status).toBe(200);
    expect(list.body.data).toEqual([]);
  });

  it('records the credit note in the audit log', async () => {
    const entries = await owner.auditLog.findMany({
      where: { tenantId: tenantA, action: 'purchase_credit_note.created' },
      orderBy: { createdAt: 'asc' },
    });

    expect(entries).toHaveLength(2);
    expect(entries[0].metadata).toEqual({
      supplierName: `Nile ${suffix}`,
      invoiceNumber: `INV-${suffix}`,
      creditNumber: `CN-${suffix}`,
      amount: '50.00',
      reason: 'two boxes arrived damaged',
    });
  });

  it('refuses to edit or delete a recorded credit note in the database', async () => {
    const appClient = new PrismaClient({
      datasourceUrl: applicationRoleUrl(requireDatabaseUrl()),
    });
    try {
      await expect(
        appClient.purchaseCreditNote.update({
          where: { id: creditId },
          data: { reason: 'rewritten' },
        }),
      ).rejects.toThrow(/permission denied|denied/i);
      await expect(
        appClient.purchaseCreditNote.delete({ where: { id: creditId } }),
      ).rejects.toThrow(/permission denied|denied/i);
    } finally {
      await appClient.$disconnect();
    }
  });
});
