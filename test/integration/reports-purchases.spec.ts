import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { requireDatabaseUrl } from './support/app-role';

/**
 * The purchase register: what was bought in a window, one row per supplier and product.
 *
 * The check that matters is that the lines of two invoices for the same product add up into one row, and that a day
 * outside the window stays out of it, because the invoice date is a DATE column and the window is a set of days.
 */
describe('purchase register report (integration)', () => {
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
  let panadol: string;
  let augmentin: string;

  beforeAll(async () => {
    owner = new PrismaClient({ datasourceUrl: requireDatabaseUrl() });

    tenantA = (
      await owner.businessTenant.create({
        data: { name: `Register A ${suffix}`, slug: `register-a-${suffix}` },
      })
    ).id;
    tenantB = (
      await owner.businessTenant.create({
        data: { name: `Register B ${suffix}`, slug: `register-b-${suffix}` },
      })
    ).id;
    memberOfA = (
      await owner.user.create({ data: { email: `reg-a-${suffix}@example.test`, fullName: 'A' } })
    ).id;
    memberOfB = (
      await owner.user.create({ data: { email: `reg-b-${suffix}@example.test`, fullName: 'B' } })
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
    panadol = (
      await owner.product.create({
        data: { tenantId: tenantA, name: `Panadol ${suffix}`, unit: 'box', sellPrice: '27.3500' },
      })
    ).id;
    augmentin = (
      await owner.product.create({
        data: { tenantId: tenantA, name: `Augmentin ${suffix}`, unit: 'box', sellPrice: '54.0000' },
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

  function call(path: string): request.Test {
    const agent = request(app.getHttpServer());
    const asB = path.startsWith('B:');
    const url = path.replace(/^B:/, '');
    return agent
      .get(url)
      .set('x-dev-user-id', asB ? memberOfB : memberOfA)
      .set('x-tenant-id', asB ? tenantB : tenantA);
  }

  async function post(path: string, body: object): Promise<request.Response> {
    return request(app.getHttpServer())
      .post(path)
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA)
      .send(body);
  }

  it('records the invoices the register reads', async () => {
    const first = await post('/purchase-invoices', {
      branchId: branchA,
      supplierId: supplierA,
      invoiceNumber: `REG-1-${suffix}`,
      invoiceDate: '2026-12-10',
      lines: [
        { productId: panadol, quantity: '10.000', unitCost: '20.0000' },
        { productId: augmentin, quantity: '2.000', unitCost: '40.0000' },
      ],
    });
    expect(first.status).toBe(201);
    expect(first.body.data.total).toBe('280.00');

    const second = await post('/purchase-invoices', {
      branchId: branchA,
      supplierId: supplierA,
      invoiceNumber: `REG-2-${suffix}`,
      invoiceDate: '2026-12-15',
      lines: [{ productId: panadol, quantity: '5.000', unitCost: '21.0000' }],
    });
    expect(second.status).toBe(201);

    const third = await post('/purchase-invoices', {
      branchId: branchA,
      supplierId: supplierB,
      invoiceNumber: `REG-3-${suffix}`,
      invoiceDate: '2026-12-12',
      lines: [{ productId: augmentin, quantity: '1.000', unitCost: '45.0000' }],
    });
    expect(third.status).toBe(201);

    const outside = await post('/purchase-invoices', {
      branchId: branchA,
      supplierId: supplierA,
      invoiceNumber: `REG-OLD-${suffix}`,
      invoiceDate: '2026-11-01',
      lines: [{ productId: panadol, quantity: '99.000', unitCost: '20.0000' }],
    });
    expect(outside.status).toBe(201);
  });

  it('adds the lines of both invoices into one row per supplier and product', async () => {
    const response = await call('/reports/purchases?from=2026-12-01&to=2026-12-31');

    expect(response.status).toBe(200);
    expect(response.body.data).toEqual([
      {
        supplierId: supplierA,
        supplierName: `Nile ${suffix}`,
        productId: panadol,
        productName: `Panadol ${suffix}`,
        invoiceCount: 2,
        quantity: '15.000',
        amount: '305.00',
        from: '2026-11-30T22:00:00.000Z',
        until: '2026-12-31T22:00:00.000Z',
      },
      {
        supplierId: supplierA,
        supplierName: `Nile ${suffix}`,
        productId: augmentin,
        productName: `Augmentin ${suffix}`,
        invoiceCount: 1,
        quantity: '2.000',
        amount: '80.00',
        from: '2026-11-30T22:00:00.000Z',
        until: '2026-12-31T22:00:00.000Z',
      },
      {
        supplierId: supplierB,
        supplierName: `Ibn Sina ${suffix}`,
        productId: augmentin,
        productName: `Augmentin ${suffix}`,
        invoiceCount: 1,
        quantity: '1.000',
        amount: '45.00',
        from: '2026-11-30T22:00:00.000Z',
        until: '2026-12-31T22:00:00.000Z',
      },
    ]);
  });

  it('keeps an invoice outside the window out of the reading', async () => {
    const response = await call('/reports/purchases?from=2026-11-01&to=2026-11-30');

    expect(response.status).toBe(200);
    expect(response.body.data).toHaveLength(1);
    expect(response.body.data[0]).toMatchObject({ quantity: '99.000', amount: '1980.00' });
  });

  it('covers the last thirty days when no window is given', async () => {
    const response = await call('/reports/purchases');

    expect(response.status).toBe(200);
    // The December invoices are inside the default window; the November one is not.
    expect(response.body.data).toHaveLength(3);
    const amounts = response.body.data.map((row: { amount: string }) => row.amount);
    expect(amounts).not.toContain('1980.00');

    const from = new Date(response.body.data[0].from).getTime();
    const until = new Date(response.body.data[0].until).getTime();
    expect((until - from) / 86400000).toBe(30);
  });

  it('refuses a window that runs backwards', async () => {
    const response = await call('/reports/purchases?from=2026-12-31&to=2026-12-01');

    expect(response.status).toBe(400);
    expect(response.body.message).toContain('from must not be later than to');
  });

  it('shows another pharmacy nothing', async () => {
    const response = await call('B:/reports/purchases?from=2026-12-01&to=2026-12-31');

    expect(response.status).toBe(200);
    expect(response.body.data).toEqual([]);
  });
});
