import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { requireDatabaseUrl } from './support/app-role';

/**
 * Supplier invoices through the API: recorded with their lines, read back, listed for a supplier, and kept
 * inside the pharmacy that owns them.
 *
 * The money is the point of most of these tests: the total must come from the lines and the two adjustments,
 * never from the body, and a supplier's number must not be recorded twice.
 */
describe('purchase invoices module (integration)', () => {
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
  let invoiceId: string;

  beforeAll(async () => {
    owner = new PrismaClient({ datasourceUrl: requireDatabaseUrl() });

    tenantA = (
      await owner.businessTenant.create({
        data: { name: `Invoices API A ${suffix}`, slug: `invoices-api-a-${suffix}` },
      })
    ).id;
    tenantB = (
      await owner.businessTenant.create({
        data: { name: `Invoices API B ${suffix}`, slug: `invoices-api-b-${suffix}` },
      })
    ).id;
    memberOfA = (
      await owner.user.create({
        data: { email: `invoices-a-${suffix}@example.test`, fullName: 'A' },
      })
    ).id;
    memberOfB = (
      await owner.user.create({
        data: { email: `invoices-b-${suffix}@example.test`, fullName: 'B' },
      })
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
        data: { tenantId: tenantA, name: `Panadol ${suffix}`, unit: 'box', sellPrice: '27.3500' },
      })
    ).id;
    productTwo = (
      await owner.product.create({
        data: { tenantId: tenantA, name: `Augmentin ${suffix}`, unit: 'box', sellPrice: '64.0000' },
      })
    ).id;

    app = await NestFactory.create(AppModule, { logger: false });
    await app.init();
  });

  afterAll(async () => {
    const tenants = { in: [tenantA, tenantB] };
    await owner.auditLog.deleteMany({ where: { tenantId: tenants } });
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

  function call(method: 'get' | 'post', path: string, body?: object): request.Test {
    const agent = request(app.getHttpServer());
    const asB = path.startsWith('B:');
    const url = path.replace(/^B:/, '');
    const started = method === 'get' ? agent.get(url) : agent.post(url);
    const sent = started
      .set('x-dev-user-id', asB ? memberOfB : memberOfA)
      .set('x-tenant-id', asB ? tenantB : tenantA);
    return body === undefined ? sent : sent.send(body);
  }

  it('records an invoice and computes the total from its lines', async () => {
    const response = await call('post', '/purchase-invoices', {
      branchId: branchA,
      supplierId: supplierA,
      invoiceNumber: `INV-${suffix}`,
      invoiceDate: '2026-12-24',
      dueDate: '2027-01-23',
      discountTotal: '8.44',
      taxTotal: '33.00',
      note: 'delivered in two crates',
      // A total in the body is ignored: the server works it out from the lines.
      total: '1.00',
      lines: [
        { productId: productOne, quantity: '12.500', unitCost: '18.2750' },
        { productId: productTwo, quantity: '1.000', unitCost: '52.1000' },
      ],
    });

    expect(response.status).toBe(201);
    const invoice = response.body.data;
    expect(invoice.invoiceNumber).toBe(`INV-${suffix}`);
    expect(invoice.supplierName).toBe(`Nile ${suffix}`);
    expect(invoice.branchName).toBe('Main');
    expect(invoice.subtotal).toBe('280.54');
    expect(invoice.discountTotal).toBe('8.44');
    expect(invoice.taxTotal).toBe('33.00');
    expect(invoice.total).toBe('305.10');
    expect(invoice.lines).toHaveLength(2);
    expect(invoice.dueDate.slice(0, 10)).toBe('2027-01-23');
    invoiceId = invoice.id;
  });

  it('reads the invoice back with its lines', async () => {
    const response = await call('get', `/purchase-invoices/${invoiceId}`);

    expect(response.status).toBe(200);
    expect(response.body.data.total).toBe('305.10');
    expect(
      response.body.data.lines.map((line: { lineTotal: string }) => line.lineTotal).sort(),
    ).toEqual(['228.44', '52.10']);
  });

  it('refuses the same supplier number twice', async () => {
    const response = await call('post', '/purchase-invoices', {
      branchId: branchA,
      supplierId: supplierA,
      invoiceNumber: `INV-${suffix}`,
      invoiceDate: '2026-12-25',
      lines: [{ productId: productOne, quantity: '1.000', unitCost: '1.0000' }],
    });

    expect(response.status).toBe(409);
    expect(response.body.message).toMatch(/already has an invoice numbered/);
  });

  it('lists a supplier invoices newest first, and filters by date window', async () => {
    const older = await call('post', '/purchase-invoices', {
      branchId: branchA,
      supplierId: supplierA,
      invoiceNumber: `INV-OLD-${suffix}`,
      invoiceDate: '2026-11-30',
      lines: [{ productId: productOne, quantity: '1.000', unitCost: '10.0000' }],
    });
    expect(older.status).toBe(201);

    const all = await call('get', `/purchase-invoices?supplierId=${supplierA}`);
    expect(all.status).toBe(200);
    expect(all.body.data.map((row: { invoiceNumber: string }) => row.invoiceNumber)).toEqual([
      `INV-${suffix}`,
      `INV-OLD-${suffix}`,
    ]);

    const december = await call(
      'get',
      `/purchase-invoices?supplierId=${supplierA}&from=2026-12-01&to=2026-12-24`,
    );
    expect(december.status).toBe(200);
    expect(december.body.data).toHaveLength(1);
    expect(december.body.data[0].invoiceNumber).toBe(`INV-${suffix}`);
  });

  it('refuses a discount larger than the subtotal', async () => {
    const response = await call('post', '/purchase-invoices', {
      branchId: branchA,
      supplierId: supplierA,
      invoiceNumber: `INV-BIG-${suffix}`,
      invoiceDate: '2026-12-24',
      discountTotal: '500.00',
      lines: [{ productId: productOne, quantity: '1.000', unitCost: '10.0000' }],
    });

    expect(response.status).toBe(409);
    expect(response.body.message).toMatch(/larger than the subtotal/);
  });

  it('refuses another pharmacy branch, supplier or product', async () => {
    const foreignBranch = await call('post', '/purchase-invoices', {
      branchId: branchB,
      supplierId: supplierA,
      invoiceNumber: `INV-FB-${suffix}`,
      invoiceDate: '2026-12-24',
      lines: [{ productId: productOne, quantity: '1.000', unitCost: '1.0000' }],
    });
    expect(foreignBranch.status).toBe(404);

    const foreignSupplier = await call('post', '/purchase-invoices', {
      branchId: branchA,
      supplierId: supplierB,
      invoiceNumber: `INV-FS-${suffix}`,
      invoiceDate: '2026-12-24',
      lines: [{ productId: productOne, quantity: '1.000', unitCost: '1.0000' }],
    });
    expect(foreignSupplier.status).toBe(404);

    const foreignProduct = await call('post', '/purchase-invoices', {
      branchId: branchA,
      supplierId: supplierA,
      invoiceNumber: `INV-FP-${suffix}`,
      invoiceDate: '2026-12-24',
      lines: [
        {
          productId: '99999999-9999-7999-8999-999999999999',
          quantity: '1.000',
          unitCost: '1.0000',
        },
      ],
    });
    expect(foreignProduct.status).toBe(404);
  });

  it('keeps another pharmacy from reading or listing our invoices', async () => {
    const read = await call('get', `B:/purchase-invoices/${invoiceId}`);
    expect(read.status).toBe(404);

    const list = await call('get', 'B:/purchase-invoices');
    expect(list.status).toBe(200);
    expect(list.body.data).toEqual([]);
  });

  it('records the invoice in the audit log', async () => {
    const entries = await owner.auditLog.findMany({
      where: { tenantId: tenantA, entityType: 'purchase_invoice' },
      orderBy: { createdAt: 'asc' },
    });

    expect(entries[0].action).toBe('purchase_invoice.created');
    expect(entries[0].metadata).toEqual({
      supplierName: `Nile ${suffix}`,
      invoiceNumber: `INV-${suffix}`,
      total: '305.10',
      lineCount: 2,
    });
  });

  it('refuses bad input and a malformed id', async () => {
    const noLines = await call('post', '/purchase-invoices', {
      branchId: branchA,
      supplierId: supplierA,
      invoiceNumber: `INV-EMPTY-${suffix}`,
      invoiceDate: '2026-12-24',
      lines: [],
    });
    expect(noLines.status).toBe(400);
    expect(noLines.body.message).toContain('lines must contain at least one line');

    const badDate = await call('post', '/purchase-invoices', {
      branchId: branchA,
      supplierId: supplierA,
      invoiceNumber: `INV-DATE-${suffix}`,
      invoiceDate: '2026-02-30',
      lines: [{ productId: productOne, quantity: '1.000', unitCost: '1.0000' }],
    });
    expect(badDate.status).toBe(400);
    expect(badDate.body.message).toContain('invoiceDate must be a real date');

    const malformed = await call('get', '/purchase-invoices/not-a-uuid');
    expect(malformed.status).toBe(400);
    expect(malformed.body.message).toContain('id must be a UUID');
  });
});
