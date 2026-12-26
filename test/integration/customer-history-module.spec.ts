import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { requireDatabaseUrl } from './support/app-role';

/**
 * A customer's history through the API: what they bought over a window, added up.
 */
describe('customer history (integration)', () => {
  let app: INestApplication;
  let owner: PrismaClient;

  const suffix = randomUUID().slice(0, 8);

  let tenantA: string;
  let tenantB: string;
  let memberOfA: string;
  let memberOfB: string;
  let branchA: string;
  let customerA: string;
  let panadol: string;
  let brufen: string;

  beforeAll(async () => {
    owner = new PrismaClient({ datasourceUrl: requireDatabaseUrl() });

    tenantA = (
      await owner.businessTenant.create({
        data: { name: `History A ${suffix}`, slug: `history-a-${suffix}` },
      })
    ).id;
    tenantB = (
      await owner.businessTenant.create({
        data: { name: `History B ${suffix}`, slug: `history-b-${suffix}` },
      })
    ).id;
    memberOfA = (
      await owner.user.create({ data: { email: `hist-a-${suffix}@example.test`, fullName: 'A' } })
    ).id;
    memberOfB = (
      await owner.user.create({ data: { email: `hist-b-${suffix}@example.test`, fullName: 'B' } })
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
    customerA = (
      await owner.customer.create({
        data: { tenantId: tenantA, name: `Mona ${suffix}`, phone: `+2010000${suffix}` },
      })
    ).id;
    panadol = (
      await owner.product.create({
        data: { tenantId: tenantA, name: `Panadol ${suffix}`, unit: 'box', sellPrice: '27.3500' },
      })
    ).id;
    brufen = (
      await owner.product.create({
        data: { tenantId: tenantA, name: `Brufen ${suffix}`, unit: 'box', sellPrice: '10.0000' },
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
    await owner.customer.deleteMany({ where: { tenantId: tenants } });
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

  async function sell(lines: object[], customerId: string | null = customerA): Promise<string> {
    const body: Record<string, unknown> = { lines };
    if (customerId !== null) {
      body.customerId = customerId;
    }
    const response = await request(app.getHttpServer())
      .post(`/branches/${branchA}/sales`)
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA)
      .send(body);
    expect(response.status).toBe(201);
    return response.body.data.id as string;
  }

  it('records two sales for the customer and one for nobody', async () => {
    const received = await request(app.getHttpServer())
      .post(`/branches/${branchA}/stock/receive`)
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA)
      .send({ productId: panadol, quantity: '20.000' });
    expect(received.status).toBe(201);

    const more = await request(app.getHttpServer())
      .post(`/branches/${branchA}/stock/receive`)
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA)
      .send({ productId: brufen, quantity: '20.000' });
    expect(more.status).toBe(201);

    await sell([
      { productId: panadol, quantity: '3' },
      { productId: brufen, quantity: '1' },
    ]);
    await sell([{ productId: panadol, quantity: '1' }]);

    // A sale with no customer must not land in this customer's history.
    await sell([{ productId: brufen, quantity: '5' }], null);
  });

  it('adds up what the customer bought, most money first', async () => {
    const response = await call(`/customers/${customerA}/sales/history`);

    expect(response.status).toBe(200);
    const history = response.body.data;
    expect(history).toMatchObject({
      customerId: customerA,
      customerName: `Mona ${suffix}`,
      saleCount: 2,
      total: '119.40',
      from: null,
      until: null,
    });
    expect(history.products).toEqual([
      { productId: panadol, productName: `Panadol ${suffix}`, quantity: '4.000', amount: '109.40' },
      { productId: brufen, productName: `Brufen ${suffix}`, quantity: '1.000', amount: '10.00' },
    ]);
    expect(history.lastPurchaseAt).not.toBeNull();
  });

  it('leaves a voided sale out of the history', async () => {
    const voided = await sell([{ productId: brufen, quantity: '2' }]);
    const response = await request(app.getHttpServer())
      .post(`/branches/${branchA}/sales/${voided}/void`)
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA);
    expect(response.status).toBe(200);

    const history = await call(`/customers/${customerA}/sales/history`);
    expect(history.body.data.saleCount).toBe(2);
    expect(history.body.data.total).toBe('119.40');
    expect(history.body.data.products[1].quantity).toBe('1.000');
  });

  it('reads a window, and an empty one returns nothing', async () => {
    const inside = await call(
      `/customers/${customerA}/sales/history?from=2020-01-01&to=2030-12-31`,
    );
    expect(inside.status).toBe(200);
    expect(inside.body.data.saleCount).toBe(2);

    const outside = await call(
      `/customers/${customerA}/sales/history?from=2020-01-01&to=2020-12-31`,
    );
    expect(outside.status).toBe(200);
    expect(outside.body.data.saleCount).toBe(0);
    expect(outside.body.data.total).toBe('0.00');
    expect(outside.body.data.products).toEqual([]);
  });

  it('refuses a customer that is not in this pharmacy, and a malformed id', async () => {
    const other = await call(`B:/customers/${customerA}/sales/history`);
    expect(other.status).toBe(404);

    const malformed = await call('/customers/not-a-uuid/sales/history');
    expect(malformed.status).toBe(400);
    expect(malformed.body.message).toContain('customerId must be a UUID');
  });
});
