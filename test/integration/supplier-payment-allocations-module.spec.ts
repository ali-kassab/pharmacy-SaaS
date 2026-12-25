import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { applicationRoleUrl, requireDatabaseUrl } from './support/app-role';

/**
 * Allocations through the API: what a payment settled, as a record of its own.
 *
 * The checks that matter are that a payment can be recorded and left unallocated, that it can settle several
 * invoices, that its allocations can never come to more than the payment, and that the invoice reads the
 * allocation rather than the payment.
 */
describe('supplier payment allocations module (integration)', () => {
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
  let invoiceOne: string;
  let invoiceTwo: string;
  let paymentId: string;

  beforeAll(async () => {
    owner = new PrismaClient({ datasourceUrl: requireDatabaseUrl() });

    tenantA = (
      await owner.businessTenant.create({
        data: { name: `Alloc A ${suffix}`, slug: `alloc-a-${suffix}` },
      })
    ).id;
    tenantB = (
      await owner.businessTenant.create({
        data: { name: `Alloc B ${suffix}`, slug: `alloc-b-${suffix}` },
      })
    ).id;
    memberOfA = (
      await owner.user.create({ data: { email: `alloc-a-${suffix}@example.test`, fullName: 'A' } })
    ).id;
    memberOfB = (
      await owner.user.create({ data: { email: `alloc-b-${suffix}@example.test`, fullName: 'B' } })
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

  it('records two invoices to settle', async () => {
    const first = await call('post', '/purchase-invoices', {
      branchId: branchA,
      supplierId: supplierA,
      invoiceNumber: `INV-1-${suffix}`,
      invoiceDate: '2026-12-20',
      lines: [{ productId: productA, quantity: '10.000', unitCost: '20.0000' }],
    });
    expect(first.status).toBe(201);
    invoiceOne = first.body.data.id;

    const second = await call('post', '/purchase-invoices', {
      branchId: branchA,
      supplierId: supplierA,
      invoiceNumber: `INV-2-${suffix}`,
      invoiceDate: '2026-12-22',
      lines: [{ productId: productA, quantity: '5.000', unitCost: '20.0000' }],
    });
    expect(second.status).toBe(201);
    invoiceTwo = second.body.data.id;
  });

  it('records a payment that names no invoice and leaves it unallocated', async () => {
    const response = await call('post', '/supplier-payments', {
      supplierId: supplierA,
      amount: '250.00',
      paidOn: '2026-12-24',
      method: 'bank transfer',
      reference: `TRF-${suffix}`,
    });

    expect(response.status).toBe(201);
    expect(response.body.data.purchaseInvoiceId).toBeNull();
    expect(response.body.data.allocatedTotal).toBe('0.00');
    expect(response.body.data.unallocated).toBe('250.00');
    paymentId = response.body.data.id;
  });

  it('leaves both invoices owing until the payment is allocated', async () => {
    const first = await call('get', `/purchase-invoices/${invoiceOne}`);
    const second = await call('get', `/purchase-invoices/${invoiceTwo}`);

    expect(first.body.data.paidTotal).toBe('0.00');
    expect(first.body.data.outstanding).toBe('200.00');
    expect(second.body.data.paidTotal).toBe('0.00');
    expect(second.body.data.outstanding).toBe('100.00');
  });

  it('settles the first invoice with part of the payment', async () => {
    const response = await call('post', `/supplier-payments/${paymentId}/allocations`, {
      purchaseInvoiceId: invoiceOne,
      amount: '200.00',
    });

    expect(response.status).toBe(201);
    expect(response.body.data).toMatchObject({
      paymentId,
      purchaseInvoiceId: invoiceOne,
      invoiceNumber: `INV-1-${suffix}`,
      amount: '200.00',
    });

    const invoice = await call('get', `/purchase-invoices/${invoiceOne}`);
    expect(invoice.body.data.paidTotal).toBe('200.00');
    expect(invoice.body.data.outstanding).toBe('0.00');

    const payment = await call('get', `/supplier-payments/${paymentId}`);
    expect(payment.body.data.allocatedTotal).toBe('200.00');
    expect(payment.body.data.unallocated).toBe('50.00');
  });

  it('settles the second invoice with the rest of the same payment', async () => {
    const response = await call('post', `/supplier-payments/${paymentId}/allocations`, {
      purchaseInvoiceId: invoiceTwo,
      amount: '50.00',
    });
    expect(response.status).toBe(201);

    const invoice = await call('get', `/purchase-invoices/${invoiceTwo}`);
    expect(invoice.body.data.paidTotal).toBe('50.00');
    expect(invoice.body.data.outstanding).toBe('50.00');

    const allocations = await call('get', `/supplier-payments/${paymentId}/allocations`);
    expect(allocations.status).toBe(200);
    expect(allocations.body.data.map((row: { amount: string }) => row.amount)).toEqual([
      '200.00',
      '50.00',
    ]);
  });

  it('refuses an allocation beyond what the payment has left', async () => {
    const response = await call('post', `/supplier-payments/${paymentId}/allocations`, {
      purchaseInvoiceId: invoiceTwo,
      amount: '10.00',
    });

    expect(response.status).toBe(409);
    expect(response.body.message).toBe('A payment of 250.00 has 0.00 left to allocate');
  });

  it('refuses an allocation to another supplier invoice', async () => {
    const other = await call('post', '/purchase-invoices', {
      branchId: branchA,
      supplierId: supplierB,
      invoiceNumber: `INV-OTHER-${suffix}`,
      invoiceDate: '2026-12-23',
      lines: [{ productId: productA, quantity: '1.000', unitCost: '10.0000' }],
    });
    expect(other.status).toBe(201);

    const second = await call('post', '/supplier-payments', {
      supplierId: supplierA,
      amount: '20.00',
      paidOn: '2026-12-24',
      method: 'cash',
    });
    expect(second.status).toBe(201);

    const response = await call('post', `/supplier-payments/${second.body.data.id}/allocations`, {
      purchaseInvoiceId: other.body.data.id,
      amount: '20.00',
    });

    expect(response.status).toBe(409);
    expect(response.body.message).toBe('The purchase invoice belongs to another supplier');
  });

  it('refuses an allocation of nothing, and one with no invoice', async () => {
    const nothing = await call('post', `/supplier-payments/${paymentId}/allocations`, {
      purchaseInvoiceId: invoiceOne,
      amount: '0.00',
    });
    expect(nothing.status).toBe(400);
    expect(nothing.body.message).toContain('amount must be greater than zero');

    const noInvoice = await call('post', `/supplier-payments/${paymentId}/allocations`, {
      amount: '10.00',
    });
    expect(noInvoice.status).toBe(400);
    expect(noInvoice.body.message).toContain('purchaseInvoiceId is required');
  });

  it('refuses to settle an invoice beyond what it owes, and leaves the rest unallocated', async () => {
    const payment = await call('post', '/supplier-payments', {
      supplierId: supplierA,
      amount: '75.00',
      paidOn: '2026-12-24',
      method: 'cash',
    });
    expect(payment.status).toBe(201);

    // The second invoice still owes 50.00: it was billed 100.00 and 50.00 has been allocated to it.
    const tooMuch = await call('post', `/supplier-payments/${payment.body.data.id}/allocations`, {
      purchaseInvoiceId: invoiceTwo,
      amount: '75.00',
    });
    expect(tooMuch.status).toBe(409);
    expect(tooMuch.body.message).toBe(
      `An allocation of 75.00 is larger than the 50.00 still owed on invoice INV-2-${suffix}`,
    );

    const settles = await call('post', `/supplier-payments/${payment.body.data.id}/allocations`, {
      purchaseInvoiceId: invoiceTwo,
      amount: '50.00',
    });
    expect(settles.status).toBe(201);

    const invoice = await call('get', `/purchase-invoices/${invoiceTwo}`);
    expect(invoice.body.data.total).toBe('100.00');
    expect(invoice.body.data.paidTotal).toBe('100.00');
    expect(invoice.body.data.outstanding).toBe('0.00');

    // The rest of the payment is still money that has left and settled nothing yet.
    const unallocated = await call('get', `/supplier-payments/${payment.body.data.id}`);
    expect(unallocated.body.data.allocatedTotal).toBe('50.00');
    expect(unallocated.body.data.unallocated).toBe('25.00');
  });

  it('keeps another pharmacy from reading a payment allocations', async () => {
    const response = await call('get', `B:/supplier-payments/${paymentId}/allocations`);
    expect(response.status).toBe(404);

    const allocate = await call('post', `B:/supplier-payments/${paymentId}/allocations`, {
      purchaseInvoiceId: invoiceOne,
      amount: '1.00',
    });
    expect(allocate.status).toBe(404);
  });

  it('records the allocation in the audit log', async () => {
    const entries = await owner.auditLog.findMany({
      where: { tenantId: tenantA, action: 'supplier_payment.allocated' },
      orderBy: { createdAt: 'asc' },
    });

    expect(entries).toHaveLength(3);
    expect(entries[0].metadata).toEqual({
      supplierName: `Nile ${suffix}`,
      invoiceNumber: `INV-1-${suffix}`,
      amount: '200.00',
      paymentAmount: '250.00',
    });
  });

  it('refuses to edit or delete a recorded allocation in the database', async () => {
    const appClient = new PrismaClient({
      datasourceUrl: applicationRoleUrl(requireDatabaseUrl()),
    });
    const allocation = await owner.supplierPaymentAllocation.findFirstOrThrow({
      where: { tenantId: tenantA, paymentId },
    });
    try {
      await expect(
        appClient.supplierPaymentAllocation.update({
          where: { id: allocation.id },
          data: { amount: '1.00' },
        }),
      ).rejects.toThrow(/permission denied|denied/i);
      await expect(
        appClient.supplierPaymentAllocation.delete({ where: { id: allocation.id } }),
      ).rejects.toThrow(/permission denied|denied/i);
    } finally {
      await appClient.$disconnect();
    }
  });
});
