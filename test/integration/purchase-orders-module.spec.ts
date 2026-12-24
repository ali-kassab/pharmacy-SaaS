import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { requireDatabaseUrl } from './support/app-role';

/**
 * Purchase orders through the API: a draft with its lines, read back, listed for its branch, and kept
 * inside the pharmacy that owns it.
 *
 * The money is the point of most of these tests: a quantity with three decimals multiplied by a cost
 * with four has to land on a line total with two, and the order total has to be the sum of what was
 * stored rather than of what was sent.
 */
describe('purchase orders module (integration)', () => {
  let app: INestApplication;
  let owner: PrismaClient;

  const suffix = randomUUID().slice(0, 8);

  let tenantA: string;
  let tenantB: string;
  let memberOfA: string;
  let memberOfB: string;
  let branchA: string;
  let branchB: string;
  let supplierA: string;
  let supplierB: string;
  let productOne: string;
  let productTwo: string;
  let orderId: string;

  beforeAll(async () => {
    owner = new PrismaClient({ datasourceUrl: requireDatabaseUrl() });

    tenantA = (
      await owner.businessTenant.create({
        data: { name: `Orders A ${suffix}`, slug: `orders-a-${suffix}` },
      })
    ).id;
    tenantB = (
      await owner.businessTenant.create({
        data: { name: `Orders B ${suffix}`, slug: `orders-b-${suffix}` },
      })
    ).id;
    memberOfA = (
      await owner.user.create({ data: { email: `orders-a-${suffix}@example.test`, fullName: 'A' } })
    ).id;
    memberOfB = (
      await owner.user.create({ data: { email: `orders-b-${suffix}@example.test`, fullName: 'B' } })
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
    branchB = (
      await owner.branch.create({ data: { tenantId: tenantB, name: 'Main', code: 'MAIN' } })
    ).id;
    supplierA = (
      await owner.supplier.create({ data: { tenantId: tenantA, name: `Nile ${suffix}` } })
    ).id;
    supplierB = (
      await owner.supplier.create({ data: { tenantId: tenantB, name: `Nile ${suffix}` } })
    ).id;
    productOne = (
      await owner.product.create({
        data: {
          tenantId: tenantA,
          name: `Panadol ${suffix}`,
          unit: 'box',
          sellPrice: '27.3500',
        },
      })
    ).id;
    productTwo = (
      await owner.product.create({
        data: {
          tenantId: tenantA,
          name: `Augmentin ${suffix}`,
          unit: 'box',
          sellPrice: '64.0000',
        },
      })
    ).id;

    app = await NestFactory.create(AppModule, { logger: false });
    await app.init();
  });

  afterAll(async () => {
    const tenants = { in: [tenantA, tenantB] };
    await owner.auditLog.deleteMany({ where: { tenantId: tenants } });
    await owner.purchaseOrderLine.deleteMany({ where: { tenantId: tenants } });
    await owner.purchaseOrder.deleteMany({ where: { tenantId: tenants } });
    await owner.supplier.deleteMany({ where: { tenantId: tenants } });
    await owner.product.deleteMany({ where: { tenantId: tenants } });
    await owner.branch.deleteMany({ where: { tenantId: tenants } });
    await owner.membership.deleteMany({ where: { tenantId: tenants } });
    await owner.businessTenant.deleteMany({ where: { id: tenants } });
    await owner.user.deleteMany({ where: { id: { in: [memberOfA, memberOfB] } } });
    await app.close();
    await owner.$disconnect();
  });

  function call(method: 'get' | 'post' | 'put', path: string, body?: object) {
    const agent = request(app.getHttpServer());
    const asB = path.startsWith('B:');
    const url = path.replace(/^B:/, '');
    const request_ =
      method === 'get' ? agent.get(url) : method === 'post' ? agent.post(url) : agent.put(url);
    const sent = request_
      .set('x-dev-user-id', asB ? memberOfB : memberOfA)
      .set('x-tenant-id', asB ? tenantB : tenantA);
    return body === undefined ? sent : sent.send(body);
  }

  it('creates a draft order with two lines and their money', async () => {
    const response = await call('post', `/branches/${branchA}/purchase-orders`, {
      supplierId: supplierA,
      expectedAt: '2026-12-30',
      note: 'deliver to the back door',
      lines: [
        { productId: productOne, quantity: '12.500', unitCost: '18.2750' },
        { productId: productTwo, quantity: '3.000', unitCost: '52.1000' },
      ],
    });

    expect(response.status).toBe(201);
    const order = response.body.data;
    expect(order.status).toBe('DRAFT');
    expect(order.orderedAt).toBeNull();
    expect(order.note).toBe('deliver to the back door');
    expect(order.expectedAt.slice(0, 10)).toBe('2026-12-30');
    expect(order.total).toBe('384.74');
    expect(order.lines).toHaveLength(2);
    expect(order.lines.map((line: { lineTotal: string }) => line.lineTotal).sort()).toEqual([
      '156.30',
      '228.44',
    ]);
    orderId = order.id;
  });

  it('stores the money exactly, not as a rounded float', async () => {
    const lines = await owner.purchaseOrderLine.findMany({ where: { purchaseOrderId: orderId } });
    const stored = lines.map((line) => ({
      quantity: line.quantity.toFixed(3),
      unitCost: line.unitCost.toFixed(4),
      lineTotal: line.lineTotal.toFixed(2),
    }));

    expect(stored).toEqual(
      expect.arrayContaining([
        { quantity: '12.500', unitCost: '18.2750', lineTotal: '228.44' },
        { quantity: '3.000', unitCost: '52.1000', lineTotal: '156.30' },
      ]),
    );
  });

  it('reads the order back with its lines and the product names', async () => {
    const response = await call('get', `/branches/${branchA}/purchase-orders/${orderId}`);

    expect(response.status).toBe(200);
    expect(response.body.data.supplierName).toBe(`Nile ${suffix}`);
    expect(response.body.data.lines[0].productName).toBeTruthy();
    expect(response.body.data.total).toBe('384.74');
  });

  it('lists the orders of the branch newest first', async () => {
    const second = await call('post', `/branches/${branchA}/purchase-orders`, {
      supplierId: supplierA,
      lines: [{ productId: productOne, quantity: '1.000', unitCost: '10.0000' }],
    });
    expect(second.status).toBe(201);

    const response = await call('get', `/branches/${branchA}/purchase-orders?limit=10`);

    expect(response.status).toBe(200);
    expect(response.body.data[0].id).toBe(second.body.data.id);
    expect(response.body.data[1].id).toBe(orderId);
    expect(response.body.data[1]).toMatchObject({ lineCount: 2, total: '384.74' });
  });

  it('records the order in the audit log with its total', async () => {
    const entries = await owner.auditLog.findMany({
      where: { tenantId: tenantA, entityType: 'purchase_order' },
      orderBy: { createdAt: 'asc' },
    });

    expect(entries[0].action).toBe('purchase_order.created');
    expect(entries[0].metadata).toEqual({
      supplierName: `Nile ${suffix}`,
      lineCount: 2,
      total: '384.74',
    });
  });

  it('keeps one pharmacy from reading another pharmacy order', async () => {
    const read = await call('get', `B:/branches/${branchA}/purchase-orders/${orderId}`);
    expect(read.status).toBe(404);

    const list = await call('get', `B:/branches/${branchB}/purchase-orders`);
    expect(list.status).toBe(200);
    expect(list.body.data).toEqual([]);
  });

  it('refuses another pharmacy supplier and another pharmacy branch', async () => {
    const foreignSupplier = await call('post', `/branches/${branchA}/purchase-orders`, {
      supplierId: supplierB,
      lines: [{ productId: productOne, quantity: '1.000', unitCost: '10.0000' }],
    });
    expect(foreignSupplier.status).toBe(404);

    const foreignBranch = await call('post', `/branches/${branchB}/purchase-orders`, {
      supplierId: supplierA,
      lines: [{ productId: productOne, quantity: '1.000', unitCost: '10.0000' }],
    });
    expect(foreignBranch.status).toBe(404);
  });

  it('refuses a product that is not in the pharmacy', async () => {
    const response = await call('post', `/branches/${branchA}/purchase-orders`, {
      supplierId: supplierA,
      lines: [
        {
          productId: '99999999-9999-7999-8999-999999999999',
          quantity: '1.000',
          unitCost: '10.0000',
        },
      ],
    });

    expect(response.status).toBe(404);
    expect(response.body.message).toBe('Product not found in this pharmacy');
  });

  it('refuses an order with no lines and a cost that is not a number', async () => {
    const empty = await call('post', `/branches/${branchA}/purchase-orders`, {
      supplierId: supplierA,
      lines: [],
    });
    expect(empty.status).toBe(400);
    expect(empty.body.message).toContain('lines must contain at least one line');

    const badCost = await call('post', `/branches/${branchA}/purchase-orders`, {
      supplierId: supplierA,
      lines: [{ productId: productOne, quantity: '1.000', unitCost: 'free' }],
    });
    expect(badCost.status).toBe(400);
    expect(badCost.body.message).toContain(
      'lines[0].unitCost must be a non-negative amount with at most four decimals',
    );
  });

  it('sends a draft to the supplier and records the day it was sent', async () => {
    const response = await call('post', `/branches/${branchA}/purchase-orders/${orderId}/send`);

    expect(response.status).toBe(200);
    expect(response.body.data.status).toBe('ORDERED');
    expect(response.body.data.orderedAt).toBeTruthy();

    const stored = await owner.purchaseOrder.findUnique({ where: { id: orderId } });
    expect(stored?.status).toBe('ORDERED');
    expect(stored?.orderedAt).not.toBeNull();
  });

  it('refuses to send the same order twice', async () => {
    const response = await call('post', `/branches/${branchA}/purchase-orders/${orderId}/send`);

    expect(response.status).toBe(409);
    expect(response.body.message).toBe('Only a draft order can be sent; this one is ORDERED');
  });

  it('cancels a draft and keeps the row', async () => {
    const draft = await call('post', `/branches/${branchA}/purchase-orders`, {
      supplierId: supplierA,
      lines: [{ productId: productTwo, quantity: '1.000', unitCost: '10.0000' }],
    });
    expect(draft.status).toBe(201);

    const response = await call(
      'post',
      `/branches/${branchA}/purchase-orders/${draft.body.data.id}/cancel`,
    );

    expect(response.status).toBe(200);
    expect(response.body.data.status).toBe('CANCELLED');

    const stored = await owner.purchaseOrder.findUnique({ where: { id: draft.body.data.id } });
    expect(stored?.status).toBe('CANCELLED');
  });

  it('refuses to cancel a sent order and to send a cancelled one', async () => {
    const cancelSent = await call('post', `/branches/${branchA}/purchase-orders/${orderId}/cancel`);
    expect(cancelSent.status).toBe(409);
    expect(cancelSent.body.message).toBe(
      'Only a draft order can be cancelled; this one is ORDERED',
    );

    const cancelled = await call('post', `/branches/${branchA}/purchase-orders`, {
      supplierId: supplierA,
      lines: [{ productId: productOne, quantity: '2.000', unitCost: '5.0000' }],
    });
    await call('post', `/branches/${branchA}/purchase-orders/${cancelled.body.data.id}/cancel`);

    const sendCancelled = await call(
      'post',
      `/branches/${branchA}/purchase-orders/${cancelled.body.data.id}/send`,
    );
    expect(sendCancelled.status).toBe(409);
    expect(sendCancelled.body.message).toBe(
      'Only a draft order can be sent; this one is CANCELLED',
    );
  });

  it('keeps another pharmacy from sending or cancelling our order', async () => {
    const send = await call('post', `B:/branches/${branchB}/purchase-orders/${orderId}/send`);
    expect(send.status).toBe(404);

    const cancel = await call('post', `B:/branches/${branchB}/purchase-orders/${orderId}/cancel`);
    expect(cancel.status).toBe(404);
  });

  it('records the send and the cancellation in the audit log', async () => {
    const entries = await owner.auditLog.findMany({
      where: { tenantId: tenantA, entityType: 'purchase_order' },
      orderBy: { createdAt: 'asc' },
    });
    const actions = entries.map((entry) => entry.action);

    expect(actions).toContain('purchase_order.sent');
    expect(actions).toContain('purchase_order.cancelled');
    const sent = entries.find((entry) => entry.action === 'purchase_order.sent');
    expect(sent?.entityId).toBe(orderId);
  });

  it('rewrites a draft and removes the line that was dropped', async () => {
    const draft = await call('post', `/branches/${branchA}/purchase-orders`, {
      supplierId: supplierA,
      lines: [
        { productId: productOne, quantity: '4.000', unitCost: '10.0000' },
        { productId: productTwo, quantity: '1.000', unitCost: '50.0000' },
      ],
    });
    expect(draft.body.data.total).toBe('90.00');
    const draftId = draft.body.data.id;

    const response = await call('put', `/branches/${branchA}/purchase-orders/${draftId}/lines`, {
      lines: [{ productId: productOne, quantity: '6.500', unitCost: '10.0000' }],
    });

    expect(response.status).toBe(200);
    expect(response.body.data.total).toBe('65.00');
    expect(response.body.data.lines).toHaveLength(1);
    expect(response.body.data.lines[0]).toMatchObject({
      productId: productOne,
      quantity: '6.500',
      lineTotal: '65.00',
    });

    const stored = await owner.purchaseOrderLine.findMany({ where: { purchaseOrderId: draftId } });
    expect(stored).toHaveLength(1);
  });

  it('refuses to rewrite an order that has already been sent', async () => {
    const response = await call('put', `/branches/${branchA}/purchase-orders/${orderId}/lines`, {
      lines: [{ productId: productOne, quantity: '1.000', unitCost: '1.0000' }],
    });

    expect(response.status).toBe(409);
    expect(response.body.message).toBe('Only a draft order can be changed; this one is ORDERED');

    const untouched = await owner.purchaseOrderLine.findMany({
      where: { purchaseOrderId: orderId },
    });
    expect(untouched).toHaveLength(2);
  });

  it('refuses a rewrite with another pharmacy product, and an empty rewrite', async () => {
    const draft = await call('post', `/branches/${branchA}/purchase-orders`, {
      supplierId: supplierA,
      lines: [{ productId: productOne, quantity: '1.000', unitCost: '1.0000' }],
    });

    const foreign = await call(
      'put',
      `/branches/${branchA}/purchase-orders/${draft.body.data.id}/lines`,
      {
        lines: [
          {
            productId: '99999999-9999-7999-8999-999999999999',
            quantity: '1.000',
            unitCost: '1.0000',
          },
        ],
      },
    );
    expect(foreign.status).toBe(404);

    const empty = await call(
      'put',
      `/branches/${branchA}/purchase-orders/${draft.body.data.id}/lines`,
      { lines: [] },
    );
    expect(empty.status).toBe(400);
    expect(empty.body.message).toContain('lines must contain at least one line');
  });

  it('keeps another pharmacy from rewriting our draft', async () => {
    const response = await call('put', `B:/branches/${branchB}/purchase-orders/${orderId}/lines`, {
      lines: [{ productId: productOne, quantity: '1.000', unitCost: '1.0000' }],
    });

    expect(response.status).toBe(404);
  });

  it('shows what the branch still has on order, grouped by supplier', async () => {
    // A fresh branch, so this test reads its own picture rather than the orders the tests above made.
    const branch = await owner.branch.create({
      data: { tenantId: tenantA, name: 'Second', code: `SEC-${suffix}` },
    });
    const secondSupplier = await owner.supplier.create({
      data: { tenantId: tenantA, name: `Ibn Sina ${suffix}` },
    });

    const raised = await Promise.all([
      call('post', `/branches/${branch.id}/purchase-orders`, {
        supplierId: supplierA,
        lines: [{ productId: productOne, quantity: '10.000', unitCost: '18.2750' }],
      }),
      call('post', `/branches/${branch.id}/purchase-orders`, {
        supplierId: supplierA,
        lines: [{ productId: productTwo, quantity: '2.000', unitCost: '52.1000' }],
      }),
      call('post', `/branches/${branch.id}/purchase-orders`, {
        supplierId: secondSupplier.id,
        lines: [{ productId: productOne, quantity: '5.000', unitCost: '20.0000' }],
      }),
      call('post', `/branches/${branch.id}/purchase-orders`, {
        supplierId: secondSupplier.id,
        lines: [{ productId: productOne, quantity: '1.000', unitCost: '20.0000' }],
      }),
    ]);

    const [first, second, third, draftOnly] = raised.map((response) => response.body.data.id);

    await call('post', `/branches/${branch.id}/purchase-orders/${first}/send`);
    await call('post', `/branches/${branch.id}/purchase-orders/${second}/send`);
    await call('post', `/branches/${branch.id}/purchase-orders/${third}/send`);
    await call('post', `/branches/${branch.id}/purchase-orders/${draftOnly}/cancel`);

    const response = await call('get', `/branches/${branch.id}/purchase-orders/open`);

    expect(response.status).toBe(200);
    const open = response.body.data;
    expect(open.branchId).toBe(branch.id);
    expect(open.orderCount).toBe(3);
    expect(open.total).toBe('386.95');
    expect(open.suppliers).toHaveLength(2);
    expect(open.suppliers[0]).toMatchObject({
      supplierId: supplierA,
      supplierName: `Nile ${suffix}`,
      orderCount: 2,
      total: '286.95',
    });
    expect(open.suppliers[1]).toMatchObject({
      supplierId: secondSupplier.id,
      orderCount: 1,
      total: '100.00',
    });
  });

  it('shows nothing on order once the branch has only drafts and cancelled orders', async () => {
    const branch = await owner.branch.create({
      data: { tenantId: tenantA, name: 'Empty', code: `EMP-${suffix}` },
    });
    await call('post', `/branches/${branch.id}/purchase-orders`, {
      supplierId: supplierA,
      lines: [{ productId: productOne, quantity: '1.000', unitCost: '9.0000' }],
    });

    const response = await call('get', `/branches/${branch.id}/purchase-orders/open`);

    expect(response.status).toBe(200);
    expect(response.body.data).toEqual({
      branchId: branch.id,
      orderCount: 0,
      total: '0.00',
      suppliers: [],
    });
  });

  it('keeps another pharmacy out of the open order picture', async () => {
    const response = await call('get', `B:/branches/${branchA}/purchase-orders/open`);

    expect(response.status).toBe(404);
  });

  it('shows the pharmacy picture across branches', async () => {
    const branch = await owner.branch.create({
      data: { tenantId: tenantA, name: 'Zamalek', code: `ZAM-${suffix}` },
    });
    const raised = await call('post', `/branches/${branch.id}/purchase-orders`, {
      supplierId: supplierA,
      lines: [{ productId: productOne, quantity: '3.000', unitCost: '10.0000' }],
    });
    await call('post', `/branches/${branch.id}/purchase-orders/${raised.body.data.id}/send`);

    const response = await call('get', '/purchase-orders/open');

    expect(response.status).toBe(200);
    const open = response.body.data;
    const zamalek = open.branches.find((row: { branchId: string }) => row.branchId === branch.id);
    expect(zamalek).toEqual({
      branchId: branch.id,
      branchName: 'Zamalek',
      orderCount: 1,
      total: '30.00',
    });
    expect(open.branches.length).toBeGreaterThan(1);
    expect(open.suppliers.some((row: { supplierId: string }) => row.supplierId === supplierA)).toBe(
      true,
    );
    const branchTotals = open.branches.reduce(
      (sum: number, row: { total: string }) => sum + Number(row.total),
      0,
    );
    expect(branchTotals.toFixed(2)).toBe(open.total);
  });

  it('keeps another pharmacy out of the pharmacy-wide picture', async () => {
    const response = await call('get', 'B:/purchase-orders/open');

    expect(response.status).toBe(200);
    expect(response.body.data.orderCount).toBe(0);
    expect(response.body.data.suppliers).toEqual([]);
    expect(response.body.data.branches).toEqual([]);
  });

  it('refuses a malformed branch and order id', async () => {
    const badBranch = await call('get', '/branches/not-a-uuid/purchase-orders');
    expect(badBranch.status).toBe(400);
    expect(badBranch.body.message).toContain('branchId must be a UUID');

    const badOrder = await call('get', `/branches/${branchA}/purchase-orders/not-a-uuid`);
    expect(badOrder.status).toBe(400);
    expect(badOrder.body.message).toContain('id must be a UUID');
  });
});
