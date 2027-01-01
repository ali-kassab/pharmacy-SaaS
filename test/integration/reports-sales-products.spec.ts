import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { DISPLAY_TIME_ZONE } from '../../src/common/date-window';
import { localDateText } from '../../src/common/zoned-time';
import { requireDatabaseUrl } from './support/app-role';

/**
 * The sales register: what sold in a window, one row per product.
 *
 * The checks that matter are that the lines of two sales add into one row, that a voided sale stays out of the
 * money, and that the reading is the pharmacy's alone.
 */
// The window ends today, not on a date written here: a sale is made when the suite runs, so a fixed end date stops
// covering it the day after it is written. Cycle 89 found this one failing at midnight on 1 January.
const TODAY = localDateText(new Date(), DISPLAY_TIME_ZONE);
const WINDOW = `from=2020-01-01&to=${TODAY}`;

describe('sales register report (integration)', () => {
  let app: INestApplication;
  let owner: PrismaClient;

  const suffix = randomUUID().slice(0, 8);

  let tenantA: string;
  let tenantB: string;
  let memberOfA: string;
  let memberOfB: string;
  let branchA: string;
  let panadol: string;
  let brufen: string;

  beforeAll(async () => {
    owner = new PrismaClient({ datasourceUrl: requireDatabaseUrl() });

    tenantA = (
      await owner.businessTenant.create({
        data: { name: `Sales reg A ${suffix}`, slug: `sales-reg-a-${suffix}` },
      })
    ).id;
    tenantB = (
      await owner.businessTenant.create({
        data: { name: `Sales reg B ${suffix}`, slug: `sales-reg-b-${suffix}` },
      })
    ).id;
    memberOfA = (
      await owner.user.create({ data: { email: `sreg-a-${suffix}@example.test`, fullName: 'A' } })
    ).id;
    memberOfB = (
      await owner.user.create({ data: { email: `sreg-b-${suffix}@example.test`, fullName: 'B' } })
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

  async function receive(productId: string, quantity: string): Promise<void> {
    const response = await request(app.getHttpServer())
      .post(`/branches/${branchA}/stock/receive`)
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA)
      .send({ productId, quantity });
    expect(response.status).toBe(201);
  }

  async function sell(lines: object[]): Promise<request.Response> {
    return request(app.getHttpServer())
      .post(`/branches/${branchA}/sales`)
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA)
      .send({ lines });
  }

  it('records the stock and the sales the register reads', async () => {
    await receive(panadol, '20.000');
    await receive(brufen, '10.000');

    const first = await sell([
      { productId: panadol, quantity: '3' },
      { productId: brufen, quantity: '2' },
    ]);
    expect(first.status).toBe(201);

    const second = await sell([{ productId: panadol, quantity: '2' }]);
    expect(second.status).toBe(201);
  });

  it('adds the sales into one row per product, largest money first', async () => {
    const response = await call(`/reports/sales-products?${WINDOW}`);

    expect(response.status).toBe(200);
    const rows = response.body.data as {
      productName: string;
      quantity: string;
      amount: string;
      saleCount: number;
    }[];
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      productId: panadol,
      productName: `Panadol ${suffix}`,
      saleCount: 2,
      quantity: '5.000',
      amount: '136.75',
    });
    expect(rows[1]).toMatchObject({
      productId: brufen,
      productName: `Brufen ${suffix}`,
      saleCount: 1,
      quantity: '2.000',
      amount: '20.00',
    });
  });

  it('leaves a voided sale out of the money', async () => {
    const voided = await owner.sale.create({
      data: {
        tenantId: tenantA,
        branchId: branchA,
        status: 'VOIDED',
        subtotal: '100.00',
        discountTotal: '0.00',
        total: '100.00',
      },
    });
    await owner.saleLine.create({
      data: {
        tenantId: tenantA,
        saleId: voided.id,
        productId: panadol,
        quantity: '100.000',
        unitPrice: '1.0000',
        discount: '0.00',
        lineTotal: '100.00',
      },
    });

    const response = await call(`/reports/sales-products?${WINDOW}`);

    expect(response.status).toBe(200);
    expect(response.body.data[0]).toMatchObject({ quantity: '5.000', amount: '136.75' });
  });

  it('leaves out a window with nothing in it', async () => {
    const response = await call('/reports/sales-products?from=2020-01-01&to=2020-12-31');

    expect(response.status).toBe(200);
    expect(response.body.data).toEqual([]);
  });

  it('covers the last thirty days when no window is given', async () => {
    const response = await call('/reports/sales-products');

    expect(response.status).toBe(200);
    expect(response.body.data).toHaveLength(2);
    const from = new Date(response.body.data[0].from).getTime();
    const until = new Date(response.body.data[0].until).getTime();
    expect((until - from) / 86400000).toBe(30);
  });

  it('shows another pharmacy nothing', async () => {
    const response = await call(`B:/reports/sales-products?${WINDOW}`);

    expect(response.status).toBe(200);
    expect(response.body.data).toEqual([]);
  });
});
