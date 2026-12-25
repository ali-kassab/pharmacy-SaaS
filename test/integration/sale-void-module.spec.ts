import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { requireDatabaseUrl } from './support/app-role';

/**
 * Voiding a sale through the API: the stock returns to the shelf, the sale stops counting as revenue, and a second
 * void is refused.
 */
describe('voiding a sale (integration)', () => {
  let app: INestApplication;
  let owner: PrismaClient;

  const suffix = randomUUID().slice(0, 8);

  let tenantA: string;
  let tenantB: string;
  let memberOfA: string;
  let memberOfB: string;
  let branchA: string;
  let panadol: string;
  let saleId: string;

  beforeAll(async () => {
    owner = new PrismaClient({ datasourceUrl: requireDatabaseUrl() });

    tenantA = (
      await owner.businessTenant.create({
        data: { name: `Void A ${suffix}`, slug: `void-a-${suffix}` },
      })
    ).id;
    tenantB = (
      await owner.businessTenant.create({
        data: { name: `Void B ${suffix}`, slug: `void-b-${suffix}` },
      })
    ).id;
    memberOfA = (
      await owner.user.create({ data: { email: `void-a-${suffix}@example.test`, fullName: 'A' } })
    ).id;
    memberOfB = (
      await owner.user.create({ data: { email: `void-b-${suffix}@example.test`, fullName: 'B' } })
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

  async function stockOf(productId: string): Promise<string> {
    const row = await owner.stockItem.findUniqueOrThrow({
      where: { branchId_productId: { branchId: branchA, productId } },
    });
    return row.quantity.toFixed(3);
  }

  it('sells three boxes and takes them off the shelf', async () => {
    const received = await call('post', `/branches/${branchA}/stock/receive`, {
      productId: panadol,
      quantity: '10.000',
    });
    expect(received.status).toBe(201);

    const sale = await call('post', `/branches/${branchA}/sales`, {
      lines: [{ productId: panadol, quantity: '3' }],
    });
    expect(sale.status).toBe(201);
    expect(sale.body.data.status).toBe('COMPLETED');
    saleId = sale.body.data.id;

    expect(await stockOf(panadol)).toBe('7.000');
  });

  it('voids the sale and puts the stock back', async () => {
    const response = await call('post', `/branches/${branchA}/sales/${saleId}/void`);

    expect(response.status).toBe(200);
    expect(response.body.data.status).toBe('VOIDED');
    expect(response.body.data.total).toBe('82.05');

    expect(await stockOf(panadol)).toBe('10.000');

    const movement = await owner.stockMovement.findFirstOrThrow({
      where: { tenantId: tenantA, referenceType: 'sale_void', referenceId: saleId },
    });
    expect(movement.reason).toBe('RETURN');
    expect(movement.quantityDelta.toFixed(3)).toBe('3.000');
  });

  it('leaves the sale out of the money once it is voided', async () => {
    const summary = await call('get', `/branches/${branchA}/sales/summary`);

    expect(summary.status).toBe(200);
    expect(summary.body.data.net).toBe('0.00');

    const register = await call('get', '/reports/sales-products');
    expect(register.status).toBe(200);
    expect(register.body.data).toEqual([]);
  });

  it('keeps the voided sale readable, with its lines untouched', async () => {
    const response = await call('get', `/branches/${branchA}/sales/${saleId}`);

    expect(response.status).toBe(200);
    expect(response.body.data.status).toBe('VOIDED');
    expect(response.body.data.lines).toHaveLength(1);
    expect(response.body.data.lines[0].lineTotal).toBe('82.05');
  });

  it('refuses a second void and puts nothing back twice', async () => {
    const response = await call('post', `/branches/${branchA}/sales/${saleId}/void`);

    expect(response.status).toBe(409);
    expect(response.body.message).toBe('This sale is already voided');
    expect(await stockOf(panadol)).toBe('10.000');
  });

  it('records the void in the audit log', async () => {
    const entries = await owner.auditLog.findMany({
      where: { tenantId: tenantA, action: 'sale.voided' },
    });

    expect(entries).toHaveLength(1);
    expect(entries[0].metadata).toEqual({ total: '82.05', lineCount: 1 });
  });

  it('keeps another pharmacy from voiding the sale', async () => {
    const response = await call('post', `B:/branches/${branchA}/sales/${saleId}/void`);

    expect(response.status).toBe(404);
    expect(await stockOf(panadol)).toBe('10.000');
  });

  it('refuses a sale that is not there', async () => {
    const missing = await call('post', `/branches/${branchA}/sales/${randomUUID()}/void`);
    expect(missing.status).toBe(404);

    const malformed = await call('post', `/branches/${branchA}/sales/not-a-uuid/void`);
    expect(malformed.status).toBe(400);
    expect(malformed.body.message).toContain('id must be a UUID');
  });
});
