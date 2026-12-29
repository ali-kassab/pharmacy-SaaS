import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { requireDatabaseUrl } from './support/app-role';

/**
 * Taking goods back. The refund follows the money that paid when the sale can say what that was, and the stock
 * returns to the batches it left. A return can never give back more than was paid, nor more than was sold.
 */
describe('sale returns module (integration)', () => {
  let app: INestApplication;
  let owner: PrismaClient;

  const suffix = randomUUID().slice(0, 8);
  let tenantA: string;
  let branchA: string;
  let memberOfA: string;
  let brufen: string;

  beforeAll(async () => {
    owner = new PrismaClient({ datasourceUrl: requireDatabaseUrl() });

    tenantA = (
      await owner.businessTenant.create({
        data: { name: `Returns A ${suffix}`, slug: `returns-a-${suffix}` },
      })
    ).id;
    branchA = (
      await owner.branch.create({ data: { tenantId: tenantA, name: 'Main', code: 'MAIN' } })
    ).id;
    memberOfA = (
      await owner.user.create({
        data: { email: `returns-a-${suffix}@example.test`, fullName: 'A' },
      })
    ).id;
    brufen = (
      await owner.product.create({
        data: { tenantId: tenantA, name: `Brufen ${suffix}`, unit: 'box', sellPrice: '10.0000' },
      })
    ).id;

    await owner.membership.create({
      data: { tenantId: tenantA, userId: memberOfA, status: 'ACTIVE' },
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

  async function receiveBatch(
    productId: string,
    batchNumber: string,
    expiryDate: string,
    quantity: string,
  ): Promise<void> {
    const response = await post(`/branches/${branchA}/stock/receive`).send({
      productId,
      quantity,
      batchNumber,
      expiryDate,
    });
    expect(response.status).toBe(201);
  }

  async function sell(body: unknown) {
    return post(`/branches/${branchA}/sales`).send(body as object);
  }

  async function shelf(productId: string): Promise<string> {
    const row = await owner.stockItem.findUnique({
      where: { branchId_productId: { branchId: branchA, productId } },
    });
    return row!.quantity.toFixed(3);
  }

  async function batchQuantity(productId: string, batchNumber: string): Promise<string> {
    const row = await owner.stockBatch.findUnique({
      where: { branchId_productId_batchNumber: { branchId: branchA, productId, batchNumber } },
    });
    return row!.quantity.toFixed(3);
  }

  async function newProduct(label: string, sellPrice = '12.0000'): Promise<string> {
    const product = await owner.product.create({
      data: { tenantId: tenantA, name: `${label} ${suffix}`, unit: 'box', sellPrice },
    });
    return product.id;
  }

  it('gives the money back to the method that paid, and the stock back to its batch', async () => {
    const productId = await newProduct('Return cash');
    await receiveBatch(productId, 'GOOD', '2029-01-31', '10');
    const sale = await sell({
      lines: [{ productId, quantity: '3' }],
      payments: [{ method: 'CASH', amount: '36.00' }],
    });
    expect(sale.status).toBe(201);
    expect(await shelf(productId)).toBe('7.000');

    const returned = await post(`/branches/${branchA}/sales/${sale.body.data.id}/returns`).send({
      lines: [{ productId, quantity: '2' }],
      reason: 'customer brought back two boxes',
    });

    expect(returned.status).toBe(201);
    expect(returned.body.data).toMatchObject({
      saleId: sale.body.data.id,
      refundMethod: 'CASH',
      refundAmount: '24.00',
      reason: 'customer brought back two boxes',
    });
    expect(returned.body.data.lines[0]).toMatchObject({ quantity: '2.000', lineTotal: '24.00' });
    expect(await shelf(productId)).toBe('9.000');
    expect(await batchQuantity(productId, 'GOOD')).toBe('9.000');
  });

  it('gives store credit when the sale was paid with more than one method', async () => {
    const productId = await newProduct('Return split');
    await receiveBatch(productId, 'GOOD', '2029-02-28', '10');
    const sale = await sell({
      lines: [{ productId, quantity: '2' }],
      payments: [
        { method: 'CASH', amount: '10.00' },
        { method: 'CARD', amount: '14.00' },
      ],
    });
    expect(sale.status).toBe(201);

    const returned = await post(`/branches/${branchA}/sales/${sale.body.data.id}/returns`).send({
      lines: [{ productId, quantity: '1' }],
      reason: 'wrong size, refunded to credit',
    });

    expect(returned.status).toBe(201);
    expect(returned.body.data.refundMethod).toBe('STORE_CREDIT');
    expect(returned.body.data.refundAmount).toBe('12.00');
  });

  it('lets the operator name the refund method', async () => {
    const productId = await newProduct('Return named');
    await receiveBatch(productId, 'GOOD', '2029-03-31', '10');
    const sale = await sell({
      lines: [{ productId, quantity: '1' }],
      payments: [{ method: 'CARD', amount: '12.00' }],
    });

    const returned = await post(`/branches/${branchA}/sales/${sale.body.data.id}/returns`).send({
      lines: [{ productId, quantity: '1' }],
      reason: 'card refund took too long, credit instead',
      refundMethod: 'STORE_CREDIT',
    });

    expect(returned.status).toBe(201);
    expect(returned.body.data.refundMethod).toBe('STORE_CREDIT');
  });

  it('refunds the discount too, so a discounted sale cannot be refunded in full', async () => {
    const productId = await newProduct('Return discount', '10.0000');
    await receiveBatch(productId, 'GOOD', '2029-04-30', '10');
    const sale = await sell({
      lines: [{ productId, quantity: '2', discount: '4.00' }],
      payments: [{ method: 'CASH', amount: '16.00' }],
    });
    expect(sale.status).toBe(201);

    const returned = await post(`/branches/${branchA}/sales/${sale.body.data.id}/returns`).send({
      lines: [{ productId, quantity: '1' }],
      reason: 'one of the two came back',
    });

    expect(returned.status).toBe(201);
    expect(returned.body.data.refundAmount).toBe('8.00');
    expect(returned.body.data.lines[0].discount).toBe('2.00');
  });

  it('refuses to return more than the sale still has', async () => {
    const productId = await newProduct('Return over');
    await receiveBatch(productId, 'GOOD', '2029-05-31', '10');
    const sale = await sell({
      lines: [{ productId, quantity: '2' }],
      payments: [{ method: 'CASH', amount: '24.00' }],
    });
    const path = `/branches/${branchA}/sales/${sale.body.data.id}/returns`;

    const first = await post(path).send({
      lines: [{ productId, quantity: '2' }],
      reason: 'both came back',
    });
    expect(first.status).toBe(201);

    const second = await post(path).send({
      lines: [{ productId, quantity: '1' }],
      reason: 'one more came back',
    });

    expect(second.status).toBe(409);
    expect(second.body.message).toMatch(/Only 0\.000 of .* is left to return on this sale/);
    expect(await shelf(productId)).toBe('10.000');
  });

  it('refuses a product the sale did not sell', async () => {
    const productId = await newProduct('Return wrong product');
    await receiveBatch(productId, 'GOOD', '2029-06-30', '10');
    const sale = await sell({
      lines: [{ productId, quantity: '1' }],
      payments: [{ method: 'CASH', amount: '12.00' }],
    });

    const returned = await post(`/branches/${branchA}/sales/${sale.body.data.id}/returns`).send({
      lines: [{ productId: brufen, quantity: '1' }],
      reason: 'not from this sale',
    });

    expect(returned.status).toBe(409);
    expect(returned.body.message).toMatch(/This sale did not sell the product/);
  });

  it('refuses a return against a voided sale', async () => {
    const productId = await newProduct('Return voided');
    await receiveBatch(productId, 'GOOD', '2029-07-31', '10');
    const sale = await sell({
      lines: [{ productId, quantity: '1' }],
      payments: [{ method: 'CASH', amount: '12.00' }],
    });
    const voided = await post(`/branches/${branchA}/sales/${sale.body.data.id}/void`).send({});
    expect(voided.status).toBe(200);

    const returned = await post(`/branches/${branchA}/sales/${sale.body.data.id}/returns`).send({
      lines: [{ productId, quantity: '1' }],
      reason: 'already voided',
    });

    expect(returned.status).toBe(409);
    expect(returned.body.message).toMatch(/voided sale cannot be returned/);
  });

  it('refuses a return with no reason', async () => {
    const productId = await newProduct('Return no reason');
    await receiveBatch(productId, 'GOOD', '2029-08-31', '10');
    const sale = await sell({
      lines: [{ productId, quantity: '1' }],
      payments: [{ method: 'CASH', amount: '12.00' }],
    });

    const returned = await post(`/branches/${branchA}/sales/${sale.body.data.id}/returns`).send({
      lines: [{ productId, quantity: '1' }],
    });

    expect(returned.status).toBe(400);
    expect(returned.body.message).toContain('reason is required and must be at least 3 characters');
  });
});
