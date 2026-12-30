import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { requireDatabaseUrl } from './support/app-role';

/**
 * What a branch made: takings, less what the goods cost, less what it paid out.
 *
 * The cost is an estimate from the average price the pharmacy has paid for the product. A product never bought cannot
 * be costed, so its revenue is reported apart rather than counted as profit.
 */
describe('profit report (integration)', () => {
  let app: INestApplication;
  let owner: PrismaClient;

  const suffix = randomUUID().slice(0, 8);
  let tenantA: string;
  let branchA: string;
  let memberOfA: string;
  let supplierA: string;
  let costed: string;
  let uncosted: string;

  beforeAll(async () => {
    owner = new PrismaClient({ datasourceUrl: requireDatabaseUrl() });

    tenantA = (
      await owner.businessTenant.create({
        data: { name: `Profit A ${suffix}`, slug: `profit-a-${suffix}` },
      })
    ).id;
    branchA = (
      await owner.branch.create({ data: { tenantId: tenantA, name: 'Main', code: 'MAIN' } })
    ).id;
    memberOfA = (
      await owner.user.create({
        data: { email: `profit-a-${suffix}@example.test`, fullName: 'A' },
      })
    ).id;
    supplierA = (
      await owner.supplier.create({
        data: { tenantId: tenantA, name: `Supplier ${suffix}`, phone: `+202${suffix}` },
      })
    ).id;
    costed = (
      await owner.product.create({
        data: { tenantId: tenantA, name: `Costed ${suffix}`, unit: 'box', sellPrice: '10.0000' },
      })
    ).id;
    uncosted = (
      await owner.product.create({
        data: {
          tenantId: tenantA,
          name: `Never bought ${suffix}`,
          unit: 'box',
          sellPrice: '12.0000',
        },
      })
    ).id;

    await owner.membership.create({
      data: { tenantId: tenantA, userId: memberOfA, status: 'ACTIVE' },
    });

    // ten boxes bought for fifty: an average cost of five each
    const invoice = await owner.purchaseInvoice.create({
      data: {
        tenantId: tenantA,
        branchId: branchA,
        supplierId: supplierA,
        invoiceNumber: `INV-${suffix}`,
        invoiceDate: new Date('2026-12-01T00:00:00.000Z'),
        subtotal: '50.00',
        total: '50.00',
      },
    });
    await owner.purchaseInvoiceLine.create({
      data: {
        tenantId: tenantA,
        purchaseInvoiceId: invoice.id,
        productId: costed,
        quantity: '10.000',
        unitCost: '5.0000',
        lineTotal: '50.00',
      },
    });

    app = await NestFactory.create(AppModule, { logger: false });
    await app.init();
  });

  afterAll(async () => {
    const tenants = { in: [tenantA] };
    await owner.auditLog.deleteMany({ where: { tenantId: tenants } });
    await owner.saleReturnLine.deleteMany({ where: { tenantId: tenants } });
    await owner.saleReturn.deleteMany({ where: { tenantId: tenants } });
    await owner.salePayment.deleteMany({ where: { tenantId: tenants } });
    await owner.saleLine.deleteMany({ where: { tenantId: tenants } });
    await owner.sale.deleteMany({ where: { tenantId: tenants } });
    await owner.expense.deleteMany({ where: { tenantId: tenants } });
    await owner.purchaseInvoiceLine.deleteMany({ where: { tenantId: tenants } });
    await owner.purchaseInvoice.deleteMany({ where: { tenantId: tenants } });
    await owner.supplier.deleteMany({ where: { tenantId: tenants } });
    await owner.stockMovement.deleteMany({ where: { tenantId: tenants } });
    await owner.stockBatch.deleteMany({ where: { tenantId: tenants } });
    await owner.stockItem.deleteMany({ where: { tenantId: tenants } });
    await owner.product.deleteMany({ where: { tenantId: tenants } });
    await owner.membership.deleteMany({ where: { tenantId: tenants } });
    await owner.branch.deleteMany({ where: { tenantId: tenants } });
    await owner.businessTenant.deleteMany({ where: { id: tenants } });
    await owner.user.deleteMany({ where: { id: memberOfA } });
    await app.close();
    await owner.$disconnect();
  });

  function post(path: string) {
    return request(app.getHttpServer())
      .post(path)
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA);
  }

  function read(path: string) {
    return request(app.getHttpServer())
      .get(path)
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA);
  }

  it('reports takings, the cost of the goods and the expenses, and the profit between them', async () => {
    for (const [productId, batch] of [
      [costed, 'COSTED'],
      [uncosted, 'UNCOSTED'],
    ] as const) {
      const received = await post(`/branches/${branchA}/stock/receive`).send({
        productId,
        quantity: '10.000',
        batchNumber: batch,
        expiryDate: '2029-01-31',
      });
      expect(received.status).toBe(201);
    }

    const sale = await post(`/branches/${branchA}/sales`).send({
      lines: [
        { productId: costed, quantity: '2' },
        { productId: uncosted, quantity: '1' },
      ],
      payments: [{ method: 'CASH', amount: '32.00' }],
    });
    expect(sale.status).toBe(201);

    const expense = await post(`/branches/${branchA}/expenses`).send({
      category: 'cleaning',
      amount: '5.00',
      method: 'CASH',
    });
    expect(expense.status).toBe(201);

    const response = await read(`/reports/branches/${branchA}/profit`);

    expect(response.status).toBe(200);
    expect(response.body.data).toMatchObject({
      branchId: branchA,
      branchName: 'Main',
      saleCount: 1,
      gross: '32.00',
      discounts: '0.00',
      net: '32.00',
      costOfGoods: '10.00',
      uncostedSales: '12.00',
      expenses: { cash: '5.00', card: '0.00', total: '5.00' },
      profit: '5.00',
    });
    expect(response.body.data.note).toContain('Estimated');
  });

  it('takes a return off both sides of the profit', async () => {
    const sales = await read(`/branches/${branchA}/sales`);
    expect(sales.status).toBe(200);
    const saleId = (sales.body.data as { id: string }[])[0].id;

    const returned = await post(`/branches/${branchA}/sales/${saleId}/returns`).send({
      lines: [{ productId: costed, quantity: '1' }],
      reason: 'one box came back',
    });
    expect(returned.status).toBe(201);
    expect(returned.body.data.refundMethod).toBe('CASH');
    expect(returned.body.data.refundAmount).toBe('10.00');

    const response = await read(`/reports/branches/${branchA}/profit`);

    expect(response.status).toBe(200);
    expect(response.body.data.returns).toEqual({ refunded: '10.00', costOfGoods: '5.00' });
    // 32.00 net less the 10.00 refund is 22.00; less 12.00 uncosted is 10.00; less the 5.00 cost left after one box
    // came back; less 5.00 expenses
    expect(response.body.data.profit).toBe('0.00');
    expect(response.body.data.costOfGoods).toBe('5.00');
  });

  it('reads a window, and an empty window is zero', async () => {
    const response = await read(
      `/reports/branches/${branchA}/profit?from=2020-01-01&to=2020-01-02`,
    );

    expect(response.status).toBe(200);
    expect(response.body.data).toMatchObject({
      saleCount: 0,
      net: '0.00',
      costOfGoods: '0.00',
      uncostedSales: '0.00',
      profit: '0.00',
    });
  });

  it('refuses a malformed window and a branch that is not there', async () => {
    const malformed = await read(`/reports/branches/${branchA}/profit?from=30-12-2026`);
    expect(malformed.status).toBe(400);

    const missing = await read(`/reports/branches/${randomUUID()}/profit`);
    expect(missing.status).toBe(404);
  });
});
