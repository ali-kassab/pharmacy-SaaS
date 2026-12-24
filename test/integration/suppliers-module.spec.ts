import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { requireDatabaseUrl } from './support/app-role';

/**
 * Suppliers through the API: created, found, corrected, switched off, and kept inside the pharmacy
 * that owns them.
 *
 * The tests that matter most are the ones that keep one pharmacy from reading another's supplier,
 * and the one that shows a supplier is retired by being switched off rather than deleted, because a
 * purchase order will point at it.
 */
describe('suppliers module (integration)', () => {
  let app: INestApplication;
  let owner: PrismaClient;

  const suffix = randomUUID().slice(0, 8);
  const supplierName = `Nile Medical ${suffix}`;

  let tenantA: string;
  let tenantB: string;
  let memberOfA: string;
  let memberOfB: string;
  let supplierA: string;

  beforeAll(async () => {
    owner = new PrismaClient({ datasourceUrl: requireDatabaseUrl() });

    tenantA = (
      await owner.businessTenant.create({
        data: { name: `Suppliers A ${suffix}`, slug: `suppliers-a-${suffix}` },
      })
    ).id;
    tenantB = (
      await owner.businessTenant.create({
        data: { name: `Suppliers B ${suffix}`, slug: `suppliers-b-${suffix}` },
      })
    ).id;
    memberOfA = (
      await owner.user.create({
        data: { email: `suppliers-a-${suffix}@example.test`, fullName: 'A' },
      })
    ).id;
    memberOfB = (
      await owner.user.create({
        data: { email: `suppliers-b-${suffix}@example.test`, fullName: 'B' },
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
    await owner.purchaseOrderLine.deleteMany({ where: { tenantId: tenants } });
    await owner.purchaseOrder.deleteMany({ where: { tenantId: tenants } });
    await owner.supplierPriceQuote.deleteMany({ where: { tenantId: tenants } });
    await owner.product.deleteMany({ where: { tenantId: tenants } });
    await owner.branch.deleteMany({ where: { tenantId: tenants } });
    await owner.supplier.deleteMany({ where: { tenantId: tenants } });
    await owner.membership.deleteMany({ where: { tenantId: tenants } });
    await owner.businessTenant.deleteMany({ where: { id: tenants } });
    await owner.user.deleteMany({ where: { id: { in: [memberOfA, memberOfB] } } });
    await app.close();
    await owner.$disconnect();
  });

  function call(method: 'get' | 'post' | 'patch', path: string, body?: object) {
    const agent = request(app.getHttpServer());
    const tenantId = path.startsWith('B:') ? tenantB : tenantA;
    const userId = path.startsWith('B:') ? memberOfB : memberOfA;
    const url = path.replace(/^B:/, '');

    const withHeaders =
      method === 'get' ? agent.get(url) : method === 'post' ? agent.post(url) : agent.patch(url);

    const sent = withHeaders.set('x-dev-user-id', userId).set('x-tenant-id', tenantId);
    return body === undefined ? sent : sent.send(body);
  }

  it('creates a supplier', async () => {
    const response = await call('post', '/suppliers', {
      name: supplierName,
      phone: '+20 2 2345 6789',
      email: `orders-${suffix}@nilemedical.example`,
      note: 'delivers on Tuesdays',
    });

    expect(response.status).toBe(201);
    expect(response.body.data).toMatchObject({
      name: supplierName,
      phone: '+20 2 2345 6789',
      email: `orders-${suffix}@nilemedical.example`,
      note: 'delivers on Tuesdays',
      isActive: true,
    });
    supplierA = response.body.data.id;
  });

  it('refuses a second supplier with the same name in the same pharmacy', async () => {
    const response = await call('post', '/suppliers', { name: supplierName });

    expect(response.status).toBe(409);
    expect(response.body.message).toMatch(/already exists/);
  });

  it('lists and reads the supplier back', async () => {
    const list = await call('get', '/suppliers');
    expect(list.status).toBe(200);
    expect(list.body.data.map((row: { id: string }) => row.id)).toContain(supplierA);

    const single = await call('get', `/suppliers/${supplierA}`);
    expect(single.status).toBe(200);
    expect(single.body.data.name).toBe(supplierName);
  });

  it('corrects the name and clears the note', async () => {
    const response = await call('patch', `/suppliers/${supplierA}`, {
      name: `${supplierName} Co`,
      note: null,
    });

    expect(response.status).toBe(200);
    expect(response.body.data.name).toBe(`${supplierName} Co`);
    expect(response.body.data.note).toBeNull();
  });

  it('switches the supplier off and keeps the row', async () => {
    const response = await call('patch', `/suppliers/${supplierA}`, { isActive: false });

    expect(response.status).toBe(200);
    expect(response.body.data.isActive).toBe(false);

    const stillThere = await owner.supplier.findUnique({ where: { id: supplierA } });
    expect(stillThere?.isActive).toBe(false);
  });

  it('records the change in the audit log without the phone number', async () => {
    const entries = await owner.auditLog.findMany({
      where: { tenantId: tenantA, entityType: 'supplier' },
      orderBy: { createdAt: 'asc' },
    });

    expect(entries.map((entry) => entry.action)).toEqual([
      'supplier.created',
      'supplier.updated',
      'supplier.updated',
    ]);
    expect(entries[1].metadata).toEqual({ changed: ['name', 'note'] });
    expect(entries[2].metadata).toEqual({ changed: ['isActive'] });
    expect(JSON.stringify(entries)).not.toContain('+20 2 2345 6789');
  });

  it('shows the supplier with its open orders and its current prices', async () => {
    const product = await owner.product.create({
      data: {
        tenantId: tenantA,
        name: `Panadol overview ${suffix}`,
        unit: 'box',
        sellPrice: '27.3500',
      },
    });

    const quote = await call('post', '/price-quotes', {
      supplierId: supplierA,
      productId: product.id,
      unitCost: '18.2750',
      quotedOn: '2026-12-24',
    });
    expect(quote.status).toBe(201);

    const expired = await call('post', '/price-quotes', {
      supplierId: supplierA,
      productId: product.id,
      unitCost: '15.0000',
      quotedOn: '2026-11-01',
      validUntil: '2026-11-30',
    });
    expect(expired.status).toBe(201);

    // The suite switched this supplier off earlier, and an order cannot be raised against a switched-off one.
    const switchedOn = await call('patch', `/suppliers/${supplierA}`, { isActive: true });
    expect(switchedOn.status).toBe(200);

    const branch = await owner.branch.create({
      data: { tenantId: tenantA, name: 'Main', code: `OVW-${suffix}` },
    });

    const order = await call('post', `/branches/${branch.id}/purchase-orders`, {
      supplierId: supplierA,
      lines: [{ productId: product.id, quantity: '2.000', unitCost: '18.2750' }],
    });
    expect(order.status).toBe(201);
    await call('post', `/branches/${branch.id}/purchase-orders/${order.body.data.id}/send`);

    const response = await call('get', `/suppliers/${supplierA}/overview`);

    expect(response.status).toBe(200);
    const overview = response.body.data;
    // The earlier test renamed the supplier, so this asserts the record rather than the original name.
    expect(overview.supplier.name).toBe(`${supplierName} Co`);
    expect(overview.openOrders.orderCount).toBe(1);
    expect(overview.openOrders.total).toBe('36.55');
    expect(overview.openOrders.orders[0]).toMatchObject({ branchName: 'Main', lineCount: 1 });
    // The current quote is listed, the expired one is not.
    expect(overview.currentPrices).toHaveLength(1);
    expect(overview.currentPrices[0]).toMatchObject({
      productId: product.id,
      unitCost: '18.2750',
    });
  });

  it('keeps another pharmacy out of a supplier overview', async () => {
    const response = await call('get', `B:/suppliers/${supplierA}/overview`);

    expect(response.status).toBe(404);
  });

  it('refuses an empty update and a malformed id', async () => {
    const empty = await call('patch', `/suppliers/${supplierA}`, {});
    expect(empty.status).toBe(400);
    expect(empty.body.message).toContain(
      'nothing to update: send name, phone, email, note or isActive',
    );

    const malformed = await call('get', '/suppliers/not-a-uuid');
    expect(malformed.status).toBe(400);
    expect(malformed.body.message).toContain('id must be a UUID');
  });

  it('keeps one pharmacy from reading another pharmacy supplier', async () => {
    const read = await call('get', `B:/suppliers/${supplierA}`);
    expect(read.status).toBe(404);

    const list = await call('get', 'B:/suppliers');
    expect(list.status).toBe(200);
    expect(list.body.data).toEqual([]);
  });

  it('lets another pharmacy keep a supplier with the same name', async () => {
    const response = await call('post', 'B:/suppliers', { name: supplierName });

    expect(response.status).toBe(201);
    expect(response.body.data.name).toBe(supplierName);
  });

  it('refuses a supplier with no name', async () => {
    const response = await call('post', '/suppliers', { phone: '0223456789' });

    expect(response.status).toBe(400);
    expect(response.body.message).toContain('name is required');
  });
});
