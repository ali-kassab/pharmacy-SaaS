import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Prisma, PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { requireDatabaseUrl } from './support/app-role';

/**
 * Selling through the API: the price comes from the product, the stock leaves the shelf, and a
 * cart that asks for more than the shelf holds is refused with nothing written.
 *
 * The last test is the one that matters most: two tills selling the last box at the same moment.
 * The conditional update in the database decides which sale wins, and the loser leaves no trace.
 */
describe('sales module (integration)', () => {
  let app: INestApplication;
  let owner: PrismaClient;

  const suffix = randomUUID().slice(0, 8);
  let tenantA: string;
  let tenantB: string;
  let branchA: string;
  let branchB: string;
  let memberOfA: string;
  let memberOfB: string;
  let panadol: string;
  let brufen: string;

  beforeAll(async () => {
    owner = new PrismaClient({ datasourceUrl: requireDatabaseUrl() });

    tenantA = (
      await owner.businessTenant.create({
        data: { name: `Sales mod A ${suffix}`, slug: `sales-mod-a-${suffix}` },
      })
    ).id;
    tenantB = (
      await owner.businessTenant.create({
        data: { name: `Sales mod B ${suffix}`, slug: `sales-mod-b-${suffix}` },
      })
    ).id;
    branchA = (
      await owner.branch.create({ data: { tenantId: tenantA, name: 'Main', code: 'MAIN' } })
    ).id;
    branchB = (
      await owner.branch.create({ data: { tenantId: tenantB, name: 'Main', code: 'MAIN' } })
    ).id;
    memberOfA = (
      await owner.user.create({
        data: { email: `sales-a-${suffix}@example.test`, fullName: 'A' },
      })
    ).id;
    memberOfB = (
      await owner.user.create({
        data: { email: `sales-b-${suffix}@example.test`, fullName: 'B' },
      })
    ).id;
    panadol = (
      await owner.product.create({
        data: {
          tenantId: tenantA,
          name: `Panadol ${suffix}`,
          unit: 'box',
          sellPrice: '27.3500',
        },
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
    await owner.membership.create({
      data: { tenantId: tenantB, userId: memberOfB, status: 'ACTIVE' },
    });

    app = await NestFactory.create(AppModule, { logger: false });
    await app.init();
  });

  afterAll(async () => {
    const tenants = { in: [tenantA, tenantB] };
    await owner.auditLog.deleteMany({ where: { tenantId: tenants } });
    await owner.saleLine.deleteMany({ where: { tenantId: tenants } });
    await owner.sale.deleteMany({ where: { tenantId: tenants } });
    await owner.customer.deleteMany({ where: { tenantId: tenants } });
    await owner.stockMovement.deleteMany({ where: { tenantId: tenants } });
    await owner.stockBatch.deleteMany({ where: { tenantId: tenants } });
    await owner.stockItem.deleteMany({ where: { tenantId: tenants } });
    await owner.product.deleteMany({ where: { tenantId: tenants } });
    await owner.membership.deleteMany({ where: { tenantId: tenants } });
    await owner.branch.deleteMany({ where: { tenantId: tenants } });
    await owner.businessTenant.deleteMany({ where: { id: tenants } });
    await owner.user.deleteMany({ where: { id: { in: [memberOfA, memberOfB] } } });
    await app.close();
    await owner.$disconnect();
  });

  function post(path: string, tenantId = tenantA, userId = memberOfA) {
    return request(app.getHttpServer())
      .post(path)
      .set('x-dev-user-id', userId)
      .set('x-tenant-id', tenantId);
  }

  function sell(branchId: string, body: unknown, tenantId = tenantA, userId = memberOfA) {
    return request(app.getHttpServer())
      .post(`/branches/${branchId}/sales`)
      .set('x-dev-user-id', userId)
      .set('x-tenant-id', tenantId)
      .send(body as object);
  }

  async function receive(productId: string, quantity: string): Promise<void> {
    const response = await request(app.getHttpServer())
      .post(`/branches/${branchA}/stock/receive`)
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA)
      .send({ productId, quantity });

    expect(response.status).toBe(201);
  }

  async function stockOf(productId: string): Promise<string | null> {
    const row = await owner.stockItem.findUnique({
      where: { branchId_productId: { branchId: branchA, productId } },
    });
    return row ? row.quantity.toFixed(3) : null;
  }

  async function salesCount(): Promise<number> {
    return owner.sale.count({ where: { tenantId: tenantA } });
  }

  function read(path: string, tenantId = tenantA, userId = memberOfA) {
    return request(app.getHttpServer())
      .get(path)
      .set('x-dev-user-id', userId)
      .set('x-tenant-id', tenantId);
  }

  it('sells from stock and prices the line from the product', async () => {
    await receive(panadol, '10.000');

    const response = await sell(branchA, {
      lines: [{ productId: panadol, quantity: '2', unitPrice: '0.0100' }],
    });

    expect(response.status).toBe(201);
    expect(response.body.data).toMatchObject({
      branchId: branchA,
      status: 'COMPLETED',
      subtotal: '54.70',
      discountTotal: '0.00',
      total: '54.70',
    });
    expect(response.body.data.lines[0]).toMatchObject({
      productId: panadol,
      quantity: '2.000',
      unitPrice: '27.3500',
      lineTotal: '54.70',
    });
    expect(await stockOf(panadol)).toBe('8.000');
  });

  it('writes one stock movement per line, pointing at the sale', async () => {
    const saleId = (
      await owner.sale.findFirstOrThrow({ where: { tenantId: tenantA, branchId: branchA } })
    ).id;

    const movement = await owner.stockMovement.findFirst({
      where: { tenantId: tenantA, productId: panadol, reason: 'SALE' },
    });

    expect(movement).not.toBeNull();
    expect(movement?.referenceType).toBe('sale');
    expect(movement?.referenceId).toBe(saleId);
    expect(movement?.quantityDelta.toFixed(3)).toBe('-2.000');
  });

  it('keeps the stock equal to the sum of its movements', async () => {
    const sum = await owner.stockMovement.aggregate({
      where: { tenantId: tenantA, branchId: branchA, productId: panadol },
      _sum: { quantityDelta: true },
    });

    expect(sum._sum.quantityDelta?.toFixed(3)).toBe(await stockOf(panadol));
  });

  it('records the sale in the audit log', async () => {
    const entries = await owner.auditLog.findMany({
      where: { tenantId: tenantA, action: 'sale.created' },
    });

    expect(entries).toHaveLength(1);
    expect(entries[0].entityType).toBe('sale');
    expect(entries[0].actorUserId).toBe(memberOfA);
    expect(entries[0].branchId).toBe(branchA);
  });

  it('subtracts a discount and refuses to oversell', async () => {
    const discounted = await sell(branchA, {
      lines: [{ productId: brufen, quantity: '1', discount: '1.00' }],
    });
    expect(discounted.status).toBe(409);
    expect(discounted.body.message).toMatch(/No stock of/);

    await receive(brufen, '3.000');

    const sale = await sell(branchA, {
      lines: [{ productId: brufen, quantity: '3', discount: '1.00' }],
    });
    expect(sale.status).toBe(201);
    expect(sale.body.data).toMatchObject({
      subtotal: '30.00',
      discountTotal: '1.00',
      total: '29.00',
    });
    expect(sale.body.data.lines[0].lineTotal).toBe('29.00');
  });

  it('refuses a cart larger than the stock and writes nothing', async () => {
    const before = await salesCount();
    const stockBefore = await stockOf(brufen);

    const response = await sell(branchA, { lines: [{ productId: brufen, quantity: '1' }] });

    expect(response.status).toBe(409);
    expect(response.body.message).toMatch(/Not enough stock/);
    expect(await salesCount()).toBe(before);
    expect(await stockOf(brufen)).toBe(stockBefore);
  });

  it('refuses the whole sale when one line cannot be covered', async () => {
    const before = await salesCount();
    const panadolBefore = await stockOf(panadol);

    const response = await sell(branchA, {
      lines: [
        { productId: panadol, quantity: '1' },
        { productId: brufen, quantity: '99' },
      ],
    });

    expect(response.status).toBe(409);
    expect(await salesCount()).toBe(before);
    expect(await stockOf(panadol)).toBe(panadolBefore);
  });

  it('sells the last box once when two tills ask for it together', async () => {
    const shortLived = (
      await owner.product.create({
        data: {
          tenantId: tenantA,
          name: `Last box ${suffix}`,
          unit: 'box',
          sellPrice: '5.0000',
        },
      })
    ).id;
    await receive(shortLived, '1.000');

    const [first, second] = await Promise.all([
      sell(branchA, { lines: [{ productId: shortLived, quantity: '1' }] }),
      sell(branchA, { lines: [{ productId: shortLived, quantity: '1' }] }),
    ]);

    const statuses = [first.status, second.status].sort();
    expect(statuses).toEqual([201, 409]);
    expect(await stockOf(shortLived)).toBe('0.000');

    const sold = await owner.saleLine.count({
      where: { tenantId: tenantA, productId: shortLived },
    });
    expect(sold).toBe(1);
  });

  it('refuses a sale at another tenant branch', async () => {
    const response = await sell(branchB, { lines: [{ productId: panadol, quantity: '1' }] });

    // The branch does not exist for this tenant, so the answer is a plain 404 rather than a
    // 403 that would confirm the branch exists somewhere else.
    expect(response.status).toBe(404);
    expect(response.body.message).toMatch(/Branch not found/);
  });

  it('refuses a product that belongs to another pharmacy', async () => {
    const foreign = await owner.product.create({
      data: { tenantId: tenantB, name: `Foreign ${suffix}`, unit: 'box', sellPrice: '1.0000' },
    });

    const response = await sell(branchA, { lines: [{ productId: foreign.id, quantity: '1' }] });

    expect(response.status).toBe(404);
    expect(response.body.message).toMatch(/Product not found/);
    await owner.product.delete({ where: { id: foreign.id } });
  });

  it('refuses a body with no lines', async () => {
    const response = await sell(branchA, { lines: [] });

    expect(response.status).toBe(400);
    expect(response.body.message).toContain('lines must contain at least one line');
  });

  it('stamps the sale with the user who recorded it', async () => {
    const sale = await owner.sale.findFirstOrThrow({
      where: { tenantId: tenantA, branchId: branchA },
      orderBy: { createdAt: 'asc' },
    });

    expect(sale.createdBy).toBe(memberOfA);
    expect(sale.total).toBeInstanceOf(Prisma.Decimal);
  });

  it('lists the branch sales newest first with their line counts', async () => {
    const response = await read(`/branches/${branchA}/sales`);

    expect(response.status).toBe(200);
    expect(response.body.data).toHaveLength(await salesCount());

    const created = response.body.data.map((sale: { createdAt: string }) =>
      new Date(sale.createdAt).getTime(),
    );
    expect(created).toEqual([...created].sort((left, right) => right - left));
    expect(response.body.data[0]).toMatchObject({ branchId: branchA, status: 'COMPLETED' });
    expect(response.body.data[0].lineCount).toBeGreaterThanOrEqual(1);
  });

  it('reads a plain date as the Cairo day, not the UTC day', async () => {
    const sale = await owner.sale.findFirstOrThrow({
      where: { tenantId: tenantA, branchId: branchA },
      orderBy: { createdAt: 'asc' },
    });
    // 22:30 UTC on the 21st is 00:30 on the 22nd in Cairo, so this sale belongs to the 22nd.
    await owner.sale.update({
      where: { id: sale.id },
      data: { createdAt: new Date('2026-12-21T22:30:00.000Z') },
    });

    const onTheTwentySecond = await read(
      `/branches/${branchA}/sales?from=2026-12-22&to=2026-12-22`,
    );
    expect(onTheTwentySecond.status).toBe(200);
    expect(onTheTwentySecond.body.data.map((row: { id: string }) => row.id)).toContain(sale.id);

    const onTheTwentyFirst = await read(`/branches/${branchA}/sales?from=2026-12-21&to=2026-12-21`);
    expect(onTheTwentyFirst.status).toBe(200);
    expect(onTheTwentyFirst.body.data).toHaveLength(0);
  });

  it('honours the limit and refuses a window that runs backwards', async () => {
    const limited = await read(`/branches/${branchA}/sales?limit=1`);
    expect(limited.status).toBe(200);
    expect(limited.body.data).toHaveLength(1);

    const backwards = await read(`/branches/${branchA}/sales?from=2026-12-22&to=2026-12-21`);
    expect(backwards.status).toBe(400);
    expect(backwards.body.message).toContain('from must not be later than to');
  });

  it('returns one sale with its lines', async () => {
    const sale = await owner.sale.findFirstOrThrow({
      where: { tenantId: tenantA, branchId: branchA, total: new Prisma.Decimal('54.70') },
    });

    const response = await read(`/branches/${branchA}/sales/${sale.id}`);

    expect(response.status).toBe(200);
    expect(response.body.data).toMatchObject({ id: sale.id, total: '54.70' });
    expect(response.body.data.lines).toHaveLength(1);
    expect(response.body.data.lines[0]).toMatchObject({
      productId: panadol,
      productName: `Panadol ${suffix}`,
      unitPrice: '27.3500',
      lineTotal: '54.70',
    });
  });

  it('answers 404 for a sale that does not exist and 400 for an id that is not a UUID', async () => {
    const missing = await read(`/branches/${branchA}/sales/${randomUUID()}`);
    expect(missing.status).toBe(404);
    expect(missing.body.message).toMatch(/Sale not found/);

    const malformed = await read(`/branches/${branchA}/sales/not-a-uuid`);
    expect(malformed.status).toBe(400);
    expect(malformed.body.message).toContain('id must be a UUID');
  });

  it('keeps another pharmacy from reading these sales', async () => {
    const sale = await owner.sale.findFirstOrThrow({ where: { tenantId: tenantA } });

    const response = await read(`/branches/${branchA}/sales/${sale.id}`, tenantB, memberOfB);
    expect(response.status).toBe(404);
  });

  it('summarises the money of a window', async () => {
    const response = await read(`/branches/${branchA}/sales/summary`);

    expect(response.status).toBe(200);
    const rows = await owner.sale.findMany({
      where: { tenantId: tenantA, branchId: branchA, status: 'COMPLETED' },
    });
    const net = rows.reduce((sum, sale) => sum + Number(sale.total), 0);

    expect(response.body.data.count).toBe(rows.length);
    expect(response.body.data.net).toBe(net.toFixed(2));
    expect(response.body.data.gross).toBe(
      rows.reduce((sum, sale) => sum + Number(sale.subtotal), 0).toFixed(2),
    );
    expect(response.body.data.discounts).toBe(
      rows.reduce((sum, sale) => sum + Number(sale.discountTotal), 0).toFixed(2),
    );
  });

  it('leaves a voided sale out of the money', async () => {
    const sale = await owner.sale.findFirstOrThrow({
      where: { tenantId: tenantA, branchId: branchA, status: 'COMPLETED' },
      orderBy: { createdAt: 'asc' },
    });
    const before = (await read(`/branches/${branchA}/sales/summary`)).body.data;

    await owner.sale.update({ where: { id: sale.id }, data: { status: 'VOIDED' } });
    const after = (await read(`/branches/${branchA}/sales/summary`)).body.data;

    expect(after.count).toBe(before.count - 1);
    expect(Number(after.net)).toBeCloseTo(Number(before.net) - Number(sale.total), 2);

    await owner.sale.update({ where: { id: sale.id }, data: { status: 'COMPLETED' } });
  });

  it('reports zero for a day with no sales', async () => {
    const response = await read(`/branches/${branchA}/sales/summary?from=2020-01-01&to=2020-01-01`);

    expect(response.status).toBe(200);
    expect(response.body.data).toMatchObject({
      count: 0,
      gross: '0.00',
      discounts: '0.00',
      net: '0.00',
    });
    expect(response.body.data.from).toBe('2019-12-31T22:00:00.000Z');
    expect(response.body.data.until).toBe('2020-01-01T22:00:00.000Z');
  });

  it('keeps the summary route ahead of the sale id route', async () => {
    const response = await read(`/branches/${branchA}/sales/summary?limit=1`);

    expect(response.status).toBe(200);
    expect(response.body.data).toHaveProperty('net');
  });

  it('reports what each product sold in a window', async () => {
    const response = await read(`/branches/${branchA}/sales/by-product`);

    expect(response.status).toBe(200);
    const rows = response.body.data as {
      productId: string;
      productName: string;
      quantitySold: string;
      gross: string;
      discounts: string;
      net: string;
      lineCount: number;
    }[];

    const panadolRow = rows.find((row) => row.productId === panadol);
    expect(panadolRow).toBeDefined();
    // Every panadol sale in this suite sold two boxes at 27.35 with no discount, from the first test
    // and the refused-line test that never wrote a sale.
    expect(panadolRow?.productName).toBe(`Panadol ${suffix}`);
    expect(panadolRow?.quantitySold).toBe('2.000');
    expect(panadolRow?.net).toBe('54.70');
    expect(panadolRow?.lineCount).toBe(1);

    const brufenRow = rows.find((row) => row.productId === brufen);
    expect(brufenRow?.quantitySold).toBe('3.000');
    expect(brufenRow?.discounts).toBe('1.00');
    expect(brufenRow?.gross).toBe('30.00');
    expect(brufenRow?.net).toBe('29.00');
  });

  it('leaves a voided sale out of the product figures', async () => {
    const sale = await owner.sale.findFirstOrThrow({
      where: { tenantId: tenantA, branchId: branchA, status: 'COMPLETED' },
      orderBy: { createdAt: 'asc' },
    });
    const before = (await read(`/branches/${branchA}/sales/by-product`)).body.data as {
      productId: string;
      net: string;
    }[];
    const beforePanadol = Number(before.find((row) => row.productId === panadol)?.net);

    await owner.sale.update({ where: { id: sale.id }, data: { status: 'VOIDED' } });
    const after = (await read(`/branches/${branchA}/sales/by-product`)).body.data as {
      productId: string;
      net: string;
    }[];
    const afterPanadol = after.find((row) => row.productId === panadol);

    expect(afterPanadol).toBeUndefined();
    expect(beforePanadol).toBeGreaterThan(0);

    await owner.sale.update({ where: { id: sale.id }, data: { status: 'COMPLETED' } });
  });

  it('reports no products for a window with no sales', async () => {
    const response = await read(
      `/branches/${branchA}/sales/by-product?from=2020-01-01&to=2020-01-01`,
    );

    expect(response.status).toBe(200);
    expect(response.body.data).toEqual([]);
  });

  it('keeps the by-product route ahead of the sale id route', async () => {
    const response = await read(`/branches/${branchA}/sales/by-product?limit=1`);

    expect(response.status).toBe(200);
    expect(Array.isArray(response.body.data)).toBe(true);
    expect(response.body.data.length).toBeLessThanOrEqual(1);
  });

  it('reports one row per Cairo day', async () => {
    const response = await read(`/branches/${branchA}/sales/by-day`);

    expect(response.status).toBe(200);
    const rows = response.body.data as { day: string; count: number; net: string }[];
    expect(rows.length).toBeGreaterThan(0);
    expect(rows[0].day).toMatch(/^\d{4}-\d{2}-\d{2}$/);

    const days = rows.map((row) => row.day);
    expect(days).toEqual([...days].sort().reverse());

    const total = rows.reduce((sum, row) => sum + row.count, 0);
    const counted = await owner.sale.count({
      where: { tenantId: tenantA, branchId: branchA, status: 'COMPLETED' },
    });
    expect(total).toBe(counted);
  });

  it('puts a sale just after Cairo midnight on its own day', async () => {
    // The Cairo-day test moved the first sale to 22:30 UTC on the 21st, which is 00:30 on the 22nd.
    const sale = await owner.sale.findFirstOrThrow({
      where: {
        tenantId: tenantA,
        branchId: branchA,
        createdAt: new Date('2026-12-21T22:30:00.000Z'),
      },
    });

    const response = await read(`/branches/${branchA}/sales/by-day?from=2026-12-21&to=2026-12-22`);

    expect(response.status).toBe(200);
    const rows = response.body.data as { day: string; net: string }[];
    const twentySecond = rows.find((row) => row.day === '2026-12-22');
    expect(twentySecond).toBeDefined();
    expect(Number(twentySecond?.net)).toBeGreaterThanOrEqual(Number(sale.total));

    const twentyFirst = await read(
      `/branches/${branchA}/sales/by-day?from=2026-12-21&to=2026-12-21`,
    );
    expect(twentyFirst.body.data).toEqual([]);
  });

  it('reports no days for a window with no sales', async () => {
    const response = await read(`/branches/${branchA}/sales/by-day?from=2020-01-01&to=2020-01-31`);

    expect(response.status).toBe(200);
    expect(response.body.data).toEqual([]);
  });

  it('keeps the by-day route ahead of the sale id route', async () => {
    const response = await read(`/branches/${branchA}/sales/by-day?from=2026-12-22&to=2026-12-22`);

    expect(response.status).toBe(200);
    expect(Array.isArray(response.body.data)).toBe(true);
  });

  it('puts a customer on a sale and returns their name', async () => {
    await receive(brufen, '10.000');

    const customer = await request(app.getHttpServer())
      .post('/customers')
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA)
      .send({
        name: `Sale customer ${suffix}`,
        phone: `+2012${suffix.replace(/\D/g, '').slice(0, 7)}`,
      });
    if (customer.status !== 201) {
      throw new Error(`CUSTOMER ${customer.status} ${JSON.stringify(customer.body)}`);
    }
    expect(customer.status).toBe(201);

    const response = await sell(branchA, {
      lines: [{ productId: brufen, quantity: '1' }],
      customerId: customer.body.data.id,
    });

    if (response.status !== 201) {
      console.error('SALE409', JSON.stringify(response.body));
    }
    expect(response.status).toBe(201);
    expect(response.body.data.customerId).toBe(customer.body.data.id);
    expect(response.body.data.customerName).toBe(`Sale customer ${suffix}`);

    const detail = await read(`/branches/${branchA}/sales/${response.body.data.id}`);
    expect(detail.body.data.customerName).toBe(`Sale customer ${suffix}`);
  });

  it('leaves a walk-in sale with no customer', async () => {
    const response = await sell(branchA, { lines: [{ productId: brufen, quantity: '1' }] });

    expect(response.status).toBe(201);
    expect(response.body.data.customerId).toBeNull();
    expect(response.body.data.customerName).toBeNull();
  });

  it('refuses a customer from another pharmacy', async () => {
    const foreign = await owner.customer.create({
      data: { tenantId: tenantB, name: `Foreign ${suffix}`, phone: `+2013${suffix}` },
    });

    const response = await sell(branchA, {
      lines: [{ productId: brufen, quantity: '1' }],
      customerId: foreign.id,
    });

    expect(response.status).toBe(404);
    expect(response.body.message).toMatch(/Customer not found/);

    await owner.customer.delete({ where: { id: foreign.id } });
  });

  it('shows what one customer bought, newest first, with the branch', async () => {
    const customer = await request(app.getHttpServer())
      .post('/customers')
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA)
      .send({ name: `History ${suffix}`, phone: `+2015${suffix.replace(/\D/g, '').slice(0, 7)}` });
    expect(customer.status).toBe(201);

    await receive(brufen, '5.000');
    const first = await sell(branchA, {
      lines: [{ productId: brufen, quantity: '1' }],
      customerId: customer.body.data.id,
    });
    expect(first.status).toBe(201);
    const second = await sell(branchA, {
      lines: [{ productId: brufen, quantity: '2' }],
      customerId: customer.body.data.id,
    });
    expect(second.status).toBe(201);

    // a walk-in sale in the same branch must not appear in the customer's history
    const walkIn = await sell(branchA, { lines: [{ productId: brufen, quantity: '1' }] });
    expect(walkIn.status).toBe(201);

    const response = await read(`/customers/${customer.body.data.id}/sales`);

    expect(response.status).toBe(200);
    const rows = response.body.data as { id: string; branchName: string; total: string }[];
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.id)).toEqual([second.body.data.id, first.body.data.id]);
    expect(rows[0].branchName).toBe('Main');
    expect(rows[0].total).toBe('20.00');
  });

  it('answers 404 for the history of a customer in another pharmacy', async () => {
    const foreign = await owner.customer.create({
      data: { tenantId: tenantB, name: `Elsewhere ${suffix}`, phone: `+2016${suffix}` },
    });

    const response = await read(`/customers/${foreign.id}/sales`);

    expect(response.status).toBe(404);
    expect(response.body.message).toMatch(/Customer not found/);

    await owner.customer.delete({ where: { id: foreign.id } });
  });

  it('refuses a customer id that is not a UUID', async () => {
    const response = await read('/customers/not-a-uuid/sales');

    expect(response.status).toBe(400);
    expect(response.body.message).toContain('customerId must be a UUID');
  });

  // The batch rule, from DECISIONS.md: stock leaves in the order it will go off the shelf, and an operator who
  // names a batch overrides that order. These four tests pin the order, the split across batches, the override and
  // the refusal, and the last one pins that a void puts the boxes back in the batch they came from.

  async function receiveBatch(
    productId: string,
    batchNumber: string,
    expiryDate: string,
    quantity: string,
  ): Promise<void> {
    const response = await request(app.getHttpServer())
      .post(`/branches/${branchA}/stock/receive`)
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA)
      .send({ productId, quantity, batchNumber, expiryDate });

    expect(response.status).toBe(201);
  }

  async function newProduct(label: string): Promise<string> {
    const product = await owner.product.create({
      data: {
        tenantId: tenantA,
        name: `${label} ${suffix}`,
        unit: 'box',
        sellPrice: '12.0000',
      },
    });
    return product.id;
  }

  async function batchesOf(productId: string): Promise<Record<string, string>> {
    const rows = await owner.stockBatch.findMany({
      where: { tenantId: tenantA, branchId: branchA, productId },
      orderBy: { batchNumber: 'asc' },
    });
    return Object.fromEntries(rows.map((row) => [row.batchNumber, row.quantity.toFixed(3)]));
  }

  async function batchIdOf(productId: string, batchNumber: string): Promise<string> {
    const row = await owner.stockBatch.findUnique({
      where: {
        branchId_productId_batchNumber: { branchId: branchA, productId, batchNumber },
      },
    });
    expect(row).not.toBeNull();
    return row!.id;
  }

  async function saleMovements(
    productId: string,
    saleId: string,
  ): Promise<{ batchId: string | null; quantityDelta: string }[]> {
    const rows = await owner.stockMovement.findMany({
      where: {
        tenantId: tenantA,
        branchId: branchA,
        productId,
        reason: 'SALE',
        referenceType: 'sale',
        referenceId: saleId,
      },
      orderBy: { createdAt: 'asc' },
      select: { batchId: true, quantityDelta: true },
    });
    return rows.map((row) => ({
      batchId: row.batchId,
      quantityDelta: row.quantityDelta.toFixed(3),
    }));
  }

  it('sells the batch that expires soonest and records which batch left', async () => {
    const productId = await newProduct('Batch order');
    // received in the opposite order to their expiry, so a first-in-first-out rule would pick the wrong one
    await receiveBatch(productId, 'LATE', '2028-12-31', '10');
    await receiveBatch(productId, 'SOON', '2027-01-31', '10');

    const response = await sell(branchA, { lines: [{ productId, quantity: '4' }] });
    expect(response.status).toBe(201);

    const movements = await saleMovements(productId, response.body.data.id);
    expect(movements).toEqual([
      { batchId: await batchIdOf(productId, 'SOON'), quantityDelta: '-4.000' },
    ]);
    expect(await batchesOf(productId)).toEqual({ LATE: '10.000', SOON: '6.000' });
  });

  it('spreads a line across batches when the first one runs out', async () => {
    const productId = await newProduct('Batch split');
    await receiveBatch(productId, 'SOON', '2027-02-28', '2');
    await receiveBatch(productId, 'LATE', '2028-06-30', '5');

    const response = await sell(branchA, { lines: [{ productId, quantity: '3' }] });
    expect(response.status).toBe(201);

    const movements = await saleMovements(productId, response.body.data.id);
    expect(movements).toEqual([
      { batchId: await batchIdOf(productId, 'SOON'), quantityDelta: '-2.000' },
      { batchId: await batchIdOf(productId, 'LATE'), quantityDelta: '-1.000' },
    ]);
    expect(await batchesOf(productId)).toEqual({ LATE: '4.000', SOON: '0.000' });
  });

  it('takes the batch the operator names even when another expires sooner', async () => {
    const productId = await newProduct('Batch override');
    await receiveBatch(productId, 'SOON', '2027-03-31', '5');
    await receiveBatch(productId, 'LATE', '2028-09-30', '5');
    const late = await batchIdOf(productId, 'LATE');

    const response = await sell(branchA, {
      lines: [{ productId, quantity: '2', batchId: late }],
    });
    expect(response.status).toBe(201);

    const movements = await saleMovements(productId, response.body.data.id);
    expect(movements).toEqual([{ batchId: late, quantityDelta: '-2.000' }]);
    expect(await batchesOf(productId)).toEqual({ LATE: '3.000', SOON: '5.000' });
  });

  it('refuses a batch that is not this product at this branch', async () => {
    const productId = await newProduct('Batch foreign');
    const otherId = await newProduct('Batch foreign other');
    await receiveBatch(productId, 'OWN', '2027-04-30', '5');
    await receiveBatch(otherId, 'OTHER', '2027-04-30', '5');

    const response = await sell(branchA, {
      lines: [{ productId, quantity: '1', batchId: await batchIdOf(otherId, 'OTHER') }],
    });

    expect(response.status).toBe(409);
    expect(response.body.message).toMatch(/is not a batch of/);
  });

  it('refuses a batch that cannot cover the line, and writes nothing', async () => {
    const productId = await newProduct('Batch short');
    // the shelf holds enough for the line, so the refusal has to come from the named batch rather than the shelf
    await receiveBatch(productId, 'SOON', '2027-05-31', '2');
    await receiveBatch(productId, 'LATE', '2028-10-31', '5');
    const before = await salesCount();
    const onHand = await stockOf(productId);

    const response = await sell(branchA, {
      lines: [{ productId, quantity: '3', batchId: await batchIdOf(productId, 'SOON') }],
    });

    expect(response.status).toBe(409);
    expect(response.body.message).toMatch(/Not enough stock of .* in batch SOON/);
    expect(await salesCount()).toBe(before);
    expect(await stockOf(productId)).toBe(onHand);
    expect(await batchesOf(productId)).toEqual({ LATE: '5.000', SOON: '2.000' });
  });

  it('puts the stock back into the batches it came from when a sale is voided', async () => {
    const productId = await newProduct('Batch void');
    await receiveBatch(productId, 'SOON', '2027-06-30', '5');
    await receiveBatch(productId, 'LATE', '2028-11-30', '5');

    const sale = await sell(branchA, { lines: [{ productId, quantity: '3' }] });
    expect(sale.status).toBe(201);
    expect(await batchesOf(productId)).toEqual({ LATE: '5.000', SOON: '2.000' });

    const voided = await request(app.getHttpServer())
      .post(`/branches/${branchA}/sales/${sale.body.data.id}/void`)
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA)
      .send({});

    expect(voided.status).toBe(200);
    expect(await batchesOf(productId)).toEqual({ LATE: '5.000', SOON: '5.000' });
    expect(await stockOf(productId)).toBe('10.000');
  });

  // The refusal has to be the right sentence: "not enough stock" sends a pharmacist to order more, "this has
  // expired" sends them to the expiry shelf. The batch row is written directly because a receipt now refuses an
  // expired delivery, and a batch reaches its expiry on the shelf rather than at the door.

  async function addExpiredBatch(
    productId: string,
    batchNumber: string,
    expiryDate: string,
    quantity: string,
  ): Promise<string> {
    const batch = await owner.stockBatch.create({
      data: {
        tenantId: tenantA,
        branchId: branchA,
        productId,
        batchNumber,
        expiryDate: new Date(`${expiryDate}T00:00:00.000Z`),
        quantity,
      },
    });
    await owner.stockItem.update({
      where: { branchId_productId: { branchId: branchA, productId } },
      data: { quantity: { increment: quantity } },
    });
    return batch.id;
  }

  it('says the stock has expired, naming the batch and its date, instead of that the shelf is short', async () => {
    const productId = await newProduct('Expired only');
    await receiveBatch(productId, 'GOOD', '2029-01-31', '5');
    await addExpiredBatch(productId, 'OLD', '2020-01-31', '3');
    const before = await salesCount();

    const response = await sell(branchA, { lines: [{ productId, quantity: '6' }] });

    expect(response.status).toBe(409);
    expect(response.body.message).toMatch(
      /Not enough usable stock of Expired only [0-9a-f]{8}: 5\.000 usable, 3\.000 expired \(batch OLD expired on 2020-01-31\), 6\.000 requested/,
    );
    expect(await salesCount()).toBe(before);
    expect(await stockOf(productId)).toBe('8.000');
    expect(await batchesOf(productId)).toEqual({ GOOD: '5.000', OLD: '3.000' });
  });

  it('sells the usable boxes of a product that also holds expired ones', async () => {
    const productId = await newProduct('Partly expired');
    await receiveBatch(productId, 'GOOD', '2029-02-28', '5');
    await addExpiredBatch(productId, 'OLD', '2020-02-29', '3');

    const response = await sell(branchA, { lines: [{ productId, quantity: '5' }] });
    expect(response.status).toBe(201);

    const movements = await saleMovements(productId, response.body.data.id);
    expect(movements).toEqual([
      { batchId: await batchIdOf(productId, 'GOOD'), quantityDelta: '-5.000' },
    ]);
    expect(await batchesOf(productId)).toEqual({ GOOD: '0.000', OLD: '3.000' });
    expect(await stockOf(productId)).toBe('3.000');
  });

  it('refuses a batch the operator named when that batch has expired', async () => {
    const productId = await newProduct('Named expired');
    await receiveBatch(productId, 'GOOD', '2029-03-31', '5');
    const old = await addExpiredBatch(productId, 'OLD', '2020-03-31', '2');

    const response = await sell(branchA, {
      lines: [{ productId, quantity: '1', batchId: old }],
    });

    expect(response.status).toBe(409);
    expect(response.body.message).toMatch(/Batch OLD expired on 2020-03-31 and cannot be sold/);
    expect(await batchesOf(productId)).toEqual({ GOOD: '5.000', OLD: '2.000' });
    expect(await stockOf(productId)).toBe('7.000');
  });

  // How the counter was paid. Cash and card are an enum, a sale can be split across both, and the tenders have to
  // add up to the sale exactly: a sale that took more or less than it rang up is a mistake to refuse, not to record.

  it('records how the counter was paid, and reads it back with the sale', async () => {
    const productId = await newProduct('Paid cash');
    await receiveBatch(productId, 'GOOD', '2029-05-31', '5');

    const sale = await sell(branchA, {
      lines: [{ productId, quantity: '1' }],
      payments: [{ method: 'CASH', amount: '12.00' }],
    });

    expect(sale.status).toBe(201);
    expect(sale.body.data.payments).toEqual([{ method: 'CASH', amount: '12.00' }]);

    const read = await request(app.getHttpServer())
      .get(`/branches/${branchA}/sales/${sale.body.data.id}`)
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA);
    expect(read.status).toBe(200);
    expect(read.body.data.payments).toEqual([{ method: 'CASH', amount: '12.00' }]);
  });

  it('records a sale split across cash and card', async () => {
    const productId = await newProduct('Paid split');
    await receiveBatch(productId, 'GOOD', '2029-06-30', '5');

    const sale = await sell(branchA, {
      lines: [{ productId, quantity: '2' }],
      payments: [
        { method: 'CASH', amount: '10.00' },
        { method: 'CARD', amount: '14.00' },
      ],
    });

    expect(sale.status).toBe(201);
    expect(sale.body.data.payments).toEqual([
      { method: 'CASH', amount: '10.00' },
      { method: 'CARD', amount: '14.00' },
    ]);
  });

  it('refuses payments that do not add up to the sale, and writes nothing', async () => {
    const productId = await newProduct('Paid short');
    await receiveBatch(productId, 'GOOD', '2029-07-31', '5');
    const before = await salesCount();

    const sale = await sell(branchA, {
      lines: [{ productId, quantity: '1' }],
      payments: [{ method: 'CARD', amount: '10.00' }],
    });

    expect(sale.status).toBe(409);
    expect(sale.body.message).toMatch(/Payments add up to 10\.00, and the sale is 12\.00/);
    expect(await salesCount()).toBe(before);
    expect(await stockOf(productId)).toBe('5.000');
  });

  it('refuses a payment method the counter does not take', async () => {
    const sale = await sell(branchA, {
      lines: [{ productId: panadol, quantity: '1' }],
      payments: [{ method: 'CHEQUE', amount: '27.35' }],
    });

    expect(sale.status).toBe(400);
    expect(sale.body.message).toContain('payments[0].method must be one of CASH, CARD');
  });

  it('leaves a sale with no payment recorded as it was', async () => {
    const productId = await newProduct('Unpaid recorded');
    await receiveBatch(productId, 'GOOD', '2029-08-31', '5');

    const sale = await sell(branchA, { lines: [{ productId, quantity: '1' }] });

    expect(sale.status).toBe(201);
    expect(sale.body.data.payments).toEqual([]);
  });

  // A till that forgot to say how it was paid leaves a sale with no tender, and the day close reports the gap rather
  // than hiding it. This closes the gap: the tender is recorded once, against the sale's own total.

  it('records the tender on a sale that had none, and the sale reads like any other afterwards', async () => {
    const productId = await newProduct('Paid later');
    await receiveBatch(productId, 'GOOD', '2029-09-30', '5');
    const sale = await sell(branchA, { lines: [{ productId, quantity: '1' }] });
    expect(sale.status).toBe(201);
    expect(sale.body.data.payments).toEqual([]);

    const recorded = await post(`/branches/${branchA}/sales/${sale.body.data.id}/payments`).send({
      payments: [{ method: 'CASH', amount: '12.00' }],
    });

    expect(recorded.status).toBe(200);
    expect(recorded.body.data.payments).toEqual([{ method: 'CASH', amount: '12.00' }]);

    const read = await request(app.getHttpServer())
      .get(`/branches/${branchA}/sales/${sale.body.data.id}`)
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA);
    expect(read.body.data.payments).toEqual([{ method: 'CASH', amount: '12.00' }]);
  });

  it('refuses to record a tender twice, or one that does not add up', async () => {
    const productId = await newProduct('Paid twice');
    await receiveBatch(productId, 'GOOD', '2029-10-31', '5');
    const sale = await sell(branchA, { lines: [{ productId, quantity: '1' }] });
    const path = `/branches/${branchA}/sales/${sale.body.data.id}/payments`;

    const short = await post(path).send({ payments: [{ method: 'CARD', amount: '5.00' }] });
    expect(short.status).toBe(409);
    expect(short.body.message).toMatch(/Payments add up to 5\.00, and the sale is 12\.00/);

    const first = await post(path).send({ payments: [{ method: 'CARD', amount: '12.00' }] });
    expect(first.status).toBe(200);

    const second = await post(path).send({ payments: [{ method: 'CASH', amount: '12.00' }] });
    expect(second.status).toBe(409);
    expect(second.body.message).toMatch(/This sale already records how it was paid/);
  });

  it('refuses to pay a voided sale', async () => {
    const productId = await newProduct('Paid voided');
    await receiveBatch(productId, 'GOOD', '2029-11-30', '5');
    const sale = await sell(branchA, { lines: [{ productId, quantity: '1' }] });
    await request(app.getHttpServer())
      .post(`/branches/${branchA}/sales/${sale.body.data.id}/void`)
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA)
      .send({});

    const recorded = await post(`/branches/${branchA}/sales/${sale.body.data.id}/payments`).send({
      payments: [{ method: 'CASH', amount: '12.00' }],
    });

    expect(recorded.status).toBe(409);
    expect(recorded.body.message).toMatch(/A voided sale cannot be paid/);
  });
});
