import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { requireDatabaseUrl } from './support/app-role';

/**
 * Supplier prices through the API: recorded, compared across suppliers, corrected and removed, and kept
 * inside the pharmacy that owns them.
 *
 * The comparison is the point of the module, so the test that matters most lists one product quoted by two
 * suppliers and expects the cheaper one first.
 */
describe('price quotes module (integration)', () => {
  let app: INestApplication;
  let owner: PrismaClient;

  const suffix = randomUUID().slice(0, 8);

  let tenantA: string;
  let tenantB: string;
  let memberOfA: string;
  let memberOfB: string;
  let supplierOne: string;
  let supplierTwo: string;
  let productA: string;
  let quoteId: string;

  beforeAll(async () => {
    owner = new PrismaClient({ datasourceUrl: requireDatabaseUrl() });

    tenantA = (
      await owner.businessTenant.create({
        data: { name: `Quotes API A ${suffix}`, slug: `quotes-api-a-${suffix}` },
      })
    ).id;
    tenantB = (
      await owner.businessTenant.create({
        data: { name: `Quotes API B ${suffix}`, slug: `quotes-api-b-${suffix}` },
      })
    ).id;
    memberOfA = (
      await owner.user.create({ data: { email: `quotes-a-${suffix}@example.test`, fullName: 'A' } })
    ).id;
    memberOfB = (
      await owner.user.create({ data: { email: `quotes-b-${suffix}@example.test`, fullName: 'B' } })
    ).id;

    await owner.membership.create({
      data: { tenantId: tenantA, userId: memberOfA, status: 'ACTIVE' },
    });
    await owner.membership.create({
      data: { tenantId: tenantB, userId: memberOfB, status: 'ACTIVE' },
    });

    supplierOne = (
      await owner.supplier.create({ data: { tenantId: tenantA, name: `Nile ${suffix}` } })
    ).id;
    supplierTwo = (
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
    await owner.supplierPriceQuote.deleteMany({ where: { tenantId: tenants } });
    await owner.supplier.deleteMany({ where: { tenantId: tenants } });
    await owner.product.deleteMany({ where: { tenantId: tenants } });
    await owner.membership.deleteMany({ where: { tenantId: tenants } });
    await owner.businessTenant.deleteMany({ where: { id: tenants } });
    await owner.user.deleteMany({ where: { id: { in: [memberOfA, memberOfB] } } });
    await app.close();
    await owner.$disconnect();
  });

  function call(
    method: 'get' | 'post' | 'patch' | 'delete',
    path: string,
    body?: object,
  ): request.Test {
    const agent = request(app.getHttpServer());
    const asB = path.startsWith('B:');
    const url = path.replace(/^B:/, '');
    const started =
      method === 'get'
        ? agent.get(url)
        : method === 'post'
          ? agent.post(url)
          : method === 'patch'
            ? agent.patch(url)
            : agent.delete(url);
    const sent = started
      .set('x-dev-user-id', asB ? memberOfB : memberOfA)
      .set('x-tenant-id', asB ? tenantB : tenantA);
    return body === undefined ? sent : sent.send(body);
  }

  it('records a quote', async () => {
    const response = await call('post', '/price-quotes', {
      supplierId: supplierOne,
      productId: productA,
      unitCost: '18.2750',
      quotedOn: '2026-12-24',
      validUntil: '2027-01-31',
      note: 'price holds until the end of January',
    });

    expect(response.status).toBe(201);
    expect(response.body.data).toMatchObject({
      supplierId: supplierOne,
      productId: productA,
      supplierName: `Nile ${suffix}`,
      productName: `Panadol ${suffix}`,
      unitCost: '18.2750',
      note: 'price holds until the end of January',
    });
    expect(response.body.data.quotedOn.slice(0, 10)).toBe('2026-12-24');
    quoteId = response.body.data.id;
  });

  it('lists the same product cheapest first across suppliers', async () => {
    const cheaper = await call('post', '/price-quotes', {
      supplierId: supplierTwo,
      productId: productA,
      unitCost: '17.9000',
      quotedOn: '2026-12-24',
    });
    expect(cheaper.status).toBe(201);

    const response = await call('get', `/price-quotes?productId=${productA}`);

    expect(response.status).toBe(200);
    expect(response.body.data).toHaveLength(2);
    expect(response.body.data[0]).toMatchObject({
      supplierName: `Ibn Sina ${suffix}`,
      unitCost: '17.9000',
    });
    expect(response.body.data[1]).toMatchObject({
      supplierName: `Nile ${suffix}`,
      unitCost: '18.2750',
    });
  });

  it('lists the best current price per product and leaves expired quotes out', async () => {
    const expiredProduct = await owner.product.create({
      data: {
        tenantId: tenantA,
        name: `Expired ${suffix}`,
        unit: 'box',
        sellPrice: '10.0000',
      },
    });
    await call('post', '/price-quotes', {
      supplierId: supplierOne,
      productId: expiredProduct.id,
      unitCost: '5.0000',
      quotedOn: '2026-11-01',
      validUntil: '2026-11-30',
    });

    const response = await call('get', '/price-quotes/best');

    expect(response.status).toBe(200);
    const rows = response.body.data;
    const panadol = rows.find((row: { productId: string }) => row.productId === productA);
    expect(panadol).toMatchObject({
      supplierName: `Ibn Sina ${suffix}`,
      unitCost: '17.9000',
      supplierCount: 2,
    });
    expect(rows.some((row: { productId: string }) => row.productId === expiredProduct.id)).toBe(
      false,
    );
  });

  it('keeps another pharmacy out of the buying list', async () => {
    const response = await call('get', 'B:/price-quotes/best');

    expect(response.status).toBe(200);
    expect(response.body.data).toEqual([]);
  });

  it('refuses a second quote from the same supplier on the same day', async () => {
    const response = await call('post', '/price-quotes', {
      supplierId: supplierOne,
      productId: productA,
      unitCost: '19.0000',
      quotedOn: '2026-12-24',
    });

    expect(response.status).toBe(409);
    expect(response.body.message).toMatch(/already quoted/);
  });

  it('corrects a quote and records what changed', async () => {
    const response = await call('patch', `/price-quotes/${quoteId}`, { unitCost: '18.5000' });

    expect(response.status).toBe(200);
    expect(response.body.data.unitCost).toBe('18.5000');

    const entries = await owner.auditLog.findMany({
      where: { tenantId: tenantA, entityType: 'supplier_price_quote' },
      orderBy: { createdAt: 'asc' },
    });
    const forThisQuote = entries.filter((entry) => entry.entityId === quoteId);
    expect(forThisQuote.map((entry) => entry.action)).toEqual([
      'supplier_price_quote.created',
      'supplier_price_quote.updated',
    ]);
    expect(forThisQuote[1].metadata).toEqual({ changed: ['unitCost'] });
  });

  it('refuses a validity date before the quote, and an empty correction', async () => {
    const badDate = await call('post', '/price-quotes', {
      supplierId: supplierOne,
      productId: productA,
      unitCost: '1.0000',
      quotedOn: '2026-12-24',
      validUntil: '2026-12-01',
    });
    expect(badDate.status).toBe(400);
    expect(badDate.body.message).toContain('validUntil must be on or after quotedOn');

    const empty = await call('patch', `/price-quotes/${quoteId}`, {});
    expect(empty.status).toBe(400);
    expect(empty.body.message).toContain('nothing to update: send unitCost, validUntil or note');
  });

  it('refuses another pharmacy supplier and product', async () => {
    const foreignSupplier = await call('post', '/price-quotes', {
      supplierId: '99999999-9999-7999-8999-999999999999',
      productId: productA,
      unitCost: '1.0000',
      quotedOn: '2026-12-24',
    });
    expect(foreignSupplier.status).toBe(404);

    const foreignProduct = await call('post', '/price-quotes', {
      supplierId: supplierOne,
      productId: '99999999-9999-7999-8999-999999999999',
      unitCost: '1.0000',
      quotedOn: '2026-12-24',
    });
    expect(foreignProduct.status).toBe(404);
  });

  it('keeps another pharmacy from reading or removing our quotes', async () => {
    const list = await call('get', `B:/price-quotes?productId=${productA}`);
    expect(list.status).toBe(200);
    expect(list.body.data).toEqual([]);

    const remove = await call('delete', `B:/price-quotes/${quoteId}`);
    expect(remove.status).toBe(404);
  });

  it('removes a quote and keeps its price in the audit log', async () => {
    const response = await call('delete', `/price-quotes/${quoteId}`);

    expect(response.status).toBe(200);
    expect(response.body.data.id).toBe(quoteId);

    const remaining = await owner.supplierPriceQuote.findUnique({ where: { id: quoteId } });
    expect(remaining).toBeNull();

    const entries = await owner.auditLog.findMany({
      where: { tenantId: tenantA, action: 'supplier_price_quote.removed' },
    });
    expect(entries).toHaveLength(1);
    expect(entries[0].metadata).toEqual({ supplierName: `Nile ${suffix}`, unitCost: '18.5000' });
  });

  it('refuses a malformed quote id', async () => {
    const response = await call('delete', '/price-quotes/not-a-uuid');

    expect(response.status).toBe(400);
    expect(response.body.message).toContain('id must be a UUID');
  });
});
