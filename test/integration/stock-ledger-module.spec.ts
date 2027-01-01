import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { requireDatabaseUrl } from './support/app-role';
import { today as todayInDisplayZone } from './support/dates';

/**
 * A product's stock ledger through the API: the movements in date order, the quantity after each, and the figures
 * that explain why the shelf holds what it holds.
 */
describe('stock ledger (integration)', () => {
  let app: INestApplication;
  let owner: PrismaClient;

  const suffix = randomUUID().slice(0, 8);

  let tenantA: string;
  let tenantB: string;
  let memberOfA: string;
  let memberOfB: string;
  let branchA: string;
  let panadol: string;

  beforeAll(async () => {
    owner = new PrismaClient({ datasourceUrl: requireDatabaseUrl() });

    tenantA = (
      await owner.businessTenant.create({
        data: { name: `Ledger A ${suffix}`, slug: `ledger-a-${suffix}` },
      })
    ).id;
    tenantB = (
      await owner.businessTenant.create({
        data: { name: `Ledger B ${suffix}`, slug: `ledger-b-${suffix}` },
      })
    ).id;
    memberOfA = (
      await owner.user.create({ data: { email: `led-a-${suffix}@example.test`, fullName: 'A' } })
    ).id;
    memberOfB = (
      await owner.user.create({ data: { email: `led-b-${suffix}@example.test`, fullName: 'B' } })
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
    panadol = (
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
    await owner.stockMovement.deleteMany({ where: { tenantId: tenants } });
    await owner.saleLine.deleteMany({ where: { tenantId: tenants } });
    await owner.sale.deleteMany({ where: { tenantId: tenants } });
    await owner.stockItem.deleteMany({ where: { tenantId: tenants } });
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

  async function post(path: string, body?: object): Promise<request.Response> {
    const sent = request(app.getHttpServer())
      .post(path)
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA);
    return body === undefined ? sent : sent.send(body);
  }

  let saleId: string;

  it('receives, sells and voids, so the ledger has three kinds of movement', async () => {
    const received = await post(`/branches/${branchA}/stock/receive`, {
      productId: panadol,
      quantity: '10.000',
    });
    expect(received.status).toBe(201);

    const sale = await post(`/branches/${branchA}/sales`, {
      lines: [{ productId: panadol, quantity: '3' }],
    });
    expect(sale.status).toBe(201);
    saleId = sale.body.data.id;

    const voided = await post(`/branches/${branchA}/sales/${saleId}/void`);
    expect(voided.status).toBe(200);
  });

  it('reads the movements in date order with the quantity after each', async () => {
    const response = await call(`/branches/${branchA}/stock/ledger?productId=${panadol}`);

    expect(response.status).toBe(200);
    const ledger = response.body.data;
    expect(ledger).toMatchObject({
      productId: panadol,
      productName: `Panadol ${suffix}`,
      unit: 'box',
      openingQuantity: '0.000',
      closingQuantity: '10.000',
      onHand: '10.000',
      truncated: false,
    });
    expect(ledger.entries).toHaveLength(3);
    expect(ledger.entries.map((entry: { reason: string }) => entry.reason)).toEqual([
      'RECEIPT',
      'SALE',
      'RETURN',
    ]);
    expect(ledger.entries.map((entry: { quantityAfter: string }) => entry.quantityAfter)).toEqual([
      '10.000',
      '7.000',
      '10.000',
    ]);
    expect(ledger.entries[1]).toMatchObject({
      quantityDelta: '-3.000',
      referenceType: 'sale',
      referenceId: saleId,
    });
    expect(ledger.entries[2]).toMatchObject({
      quantityDelta: '3.000',
      referenceType: 'sale_void',
      referenceId: saleId,
    });
  });

  it('opens at what the shelf held when the window starts', async () => {
    const today = todayInDisplayZone();
    const response = await call(
      `/branches/${branchA}/stock/ledger?productId=${panadol}&from=${today}&to=${today}`,
    );

    expect(response.status).toBe(200);
    expect(response.body.data.openingQuantity).toBe('0.000');
    expect(response.body.data.closingQuantity).toBe('10.000');
    expect(response.body.data.entries).toHaveLength(3);
  });

  it('returns an empty ledger for a window with nothing in it', async () => {
    const response = await call(
      `/branches/${branchA}/stock/ledger?productId=${panadol}&from=2020-01-01&to=2020-12-31`,
    );

    expect(response.status).toBe(200);
    expect(response.body.data.entries).toEqual([]);
    expect(response.body.data.openingQuantity).toBe('0.000');
    expect(response.body.data.closingQuantity).toBe('0.000');
  });

  it('refuses a ledger with no product, and one for another pharmacy', async () => {
    const noProduct = await call(`/branches/${branchA}/stock/ledger`);
    expect(noProduct.status).toBe(400);
    expect(noProduct.body.message).toContain('productId is required');

    const otherProduct = await call(`B:/branches/${branchA}/stock/ledger?productId=${panadol}`);
    expect(otherProduct.status).toBe(404);
  });

  it('refuses a product that is not in this pharmacy', async () => {
    const response = await call(`/branches/${branchA}/stock/ledger?productId=${randomUUID()}`);

    expect(response.status).toBe(404);
  });
});
