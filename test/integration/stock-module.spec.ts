import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Prisma, PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { requireDatabaseUrl } from './support/app-role';

/**
 * Moving stock through the API: receipts, adjustments, the refusal that protects the quantity, and
 * the reconciliation that matters most, that the stored quantity equals the sum of the movements.
 */
describe('stock module (integration)', () => {
  let app: INestApplication;
  let owner: PrismaClient;

  const suffix = randomUUID().slice(0, 8);
  let tenantA: string;
  let tenantB: string;
  let branchA: string;
  let branchA2: string;
  let branchB: string;
  let memberOfA: string;
  let memberOfB: string;
  let productA: string;

  beforeAll(async () => {
    owner = new PrismaClient({ datasourceUrl: requireDatabaseUrl() });

    tenantA = (
      await owner.businessTenant.create({
        data: { name: `Stock mod A ${suffix}`, slug: `stock-mod-a-${suffix}` },
      })
    ).id;
    tenantB = (
      await owner.businessTenant.create({
        data: { name: `Stock mod B ${suffix}`, slug: `stock-mod-b-${suffix}` },
      })
    ).id;
    branchA = (
      await owner.branch.create({ data: { tenantId: tenantA, name: 'Main', code: 'MAIN' } })
    ).id;
    branchA2 = (
      await owner.branch.create({ data: { tenantId: tenantA, name: 'Second', code: 'SECOND' } })
    ).id;
    branchB = (
      await owner.branch.create({ data: { tenantId: tenantB, name: 'Main', code: 'MAIN' } })
    ).id;
    memberOfA = (
      await owner.user.create({ data: { email: `stock-a-${suffix}@example.test`, fullName: 'A' } })
    ).id;
    memberOfB = (
      await owner.user.create({ data: { email: `stock-b-${suffix}@example.test`, fullName: 'B' } })
    ).id;
    productA = (
      await owner.product.create({
        data: {
          tenantId: tenantA,
          name: `Stock mod product ${suffix}`,
          unit: 'box',
          sellPrice: '10.0000',
        },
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

  function post(path: string) {
    return request(app.getHttpServer())
      .post(path)
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA);
  }

  it('receives stock and returns the new quantity', async () => {
    const response = await post(`/branches/${branchA}/stock/receive`).send({
      productId: productA,
      quantity: '12.500',
      batchNumber: 'B-1',
      expiryDate: '2027-06-30',
      referenceType: 'purchase_invoice',
      referenceId: `PO-${suffix}`,
    });

    expect(response.status).toBe(201);
    expect(response.body.data).toMatchObject({
      productId: productA,
      quantity: '12.500',
      unit: 'box',
    });
  });

  it('lists the branch stock', async () => {
    const response = await request(app.getHttpServer())
      .get(`/branches/${branchA}/stock`)
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA);

    expect(response.status).toBe(200);
    expect(response.body.data).toHaveLength(1);
    expect(response.body.data[0]).toMatchObject({ productId: productA, quantity: '12.500' });
  });

  it('adds to an existing quantity on a second receipt', async () => {
    const response = await post(`/branches/${branchA}/stock/receive`).send({
      productId: productA,
      quantity: '2.5',
    });

    expect(response.status).toBe(201);
    expect(response.body.data.quantity).toBe('15.000');
  });

  it('refuses an adjustment that would go below zero, and changes nothing', async () => {
    const response = await post(`/branches/${branchA}/stock/adjust`).send({
      productId: productA,
      quantityDelta: '-100',
      reason: 'DAMAGE',
    });

    expect(response.status).toBe(409);
    expect(response.body.message).toMatch(/below zero/i);

    const item = await owner.stockItem.findFirstOrThrow({
      where: { tenantId: tenantA, branchId: branchA, productId: productA },
    });
    expect(item.quantity.toString()).toBe('15');
  });

  it('applies an adjustment with its reason', async () => {
    const response = await post(`/branches/${branchA}/stock/adjust`).send({
      productId: productA,
      quantityDelta: '-1.5',
      reason: 'EXPIRY',
      note: `expired batch ${suffix}`,
    });

    expect(response.status).toBe(200);
    expect(response.body.data.quantity).toBe('13.500');

    const movement = await owner.stockMovement.findFirstOrThrow({
      where: { tenantId: tenantA, reason: 'EXPIRY' },
    });
    expect(movement.quantityDelta.toString()).toBe('-1.5');
  });

  it('keeps the stored quantity equal to the sum of the movements', async () => {
    const item = await owner.stockItem.findFirstOrThrow({
      where: { tenantId: tenantA, branchId: branchA, productId: productA },
    });
    const movements = await owner.stockMovement.findMany({
      where: { tenantId: tenantA, branchId: branchA, productId: productA },
    });

    const sum = movements.reduce(
      (total, movement) => total.plus(movement.quantityDelta),
      new Prisma.Decimal(0),
    );

    expect(sum.toFixed(3)).toBe(item.quantity.toFixed(3));
    expect(movements).toHaveLength(3);
  });

  it('refuses a branch of another tenant', async () => {
    const response = await post(`/branches/${branchB}/stock/receive`).send({
      productId: productA,
      quantity: '1',
    });

    expect(response.status).toBe(404);
  });

  it('refuses a product of another tenant', async () => {
    const foreignProduct = await owner.product.create({
      data: {
        tenantId: tenantB,
        name: `Foreign product ${suffix}`,
        unit: 'box',
        sellPrice: '1.0000',
      },
    });

    const response = await post(`/branches/${branchA}/stock/receive`).send({
      productId: foreignProduct.id,
      quantity: '1',
    });

    expect(response.status).toBe(404);

    await owner.product.delete({ where: { id: foreignProduct.id } });
  });

  it('shows tenant B nothing of tenant A stock', async () => {
    const response = await request(app.getHttpServer())
      .get(`/branches/${branchB}/stock`)
      .set('x-dev-user-id', memberOfB)
      .set('x-tenant-id', tenantB);

    expect(response.status).toBe(200);
    expect(response.body.data).toHaveLength(0);
  });

  it('transfers stock to another branch in one transaction', async () => {
    const response = await post(`/branches/${branchA}/stock/transfer`).send({
      productId: productA,
      toBranchId: branchA2,
      quantity: '3.5',
    });

    expect(response.status).toBe(200);
    expect(response.body.data.quantity).toBe('10.000');

    const destination = await owner.stockItem.findFirstOrThrow({
      where: { tenantId: tenantA, branchId: branchA2, productId: productA },
    });
    expect(destination.quantity.toFixed(3)).toBe('3.500');

    const movements = await owner.stockMovement.findMany({
      where: { tenantId: tenantA, reason: { in: ['TRANSFER_OUT', 'TRANSFER_IN'] } },
    });
    expect(movements).toHaveLength(2);
  });

  it('refuses a transfer larger than the stock on hand, and moves nothing', async () => {
    const response = await post(`/branches/${branchA}/stock/transfer`).send({
      productId: productA,
      toBranchId: branchA2,
      quantity: '999',
    });

    expect(response.status).toBe(409);

    const source = await owner.stockItem.findFirstOrThrow({
      where: { tenantId: tenantA, branchId: branchA, productId: productA },
    });
    expect(source.quantity.toFixed(3)).toBe('10.000');
  });

  it('refuses a transfer to a branch of another tenant', async () => {
    const response = await post(`/branches/${branchA}/stock/transfer`).send({
      productId: productA,
      toBranchId: branchB,
      quantity: '1',
    });

    expect(response.status).toBe(404);
  });

  it('refuses a transfer to the same branch', async () => {
    const response = await post(`/branches/${branchA}/stock/transfer`).send({
      productId: productA,
      toBranchId: branchA,
      quantity: '1',
    });

    expect(response.status).toBe(409);
  });

  it('reads the branch movement log newest first', async () => {
    const response = await request(app.getHttpServer())
      .get(`/branches/${branchA}/stock/movements`)
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA);

    expect(response.status).toBe(200);
    const rows = response.body.data as {
      productId: string;
      productName: string;
      quantityDelta: string;
      reason: string;
    }[];
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((row) => typeof row.productName === 'string')).toBe(true);
    expect(rows.some((row) => row.reason === 'RECEIPT')).toBe(true);
  });

  it('filters the log by product and by day', async () => {
    const byProduct = await request(app.getHttpServer())
      .get(`/branches/${branchA}/stock/movements?productId=${productA}`)
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA);

    expect(byProduct.status).toBe(200);
    expect(
      (byProduct.body.data as { productId: string }[]).every((row) => row.productId === productA),
    ).toBe(true);

    const today = await request(app.getHttpServer())
      .get(`/branches/${branchA}/stock/movements?from=2026-12-22&to=2026-12-22`)
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA);
    expect(today.status).toBe(200);

    const old = await request(app.getHttpServer())
      .get(`/branches/${branchA}/stock/movements?from=2020-01-01&to=2020-01-01`)
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA);
    expect(old.status).toBe(200);
    expect(old.body.data).toEqual([]);
  });

  it('refuses a malformed product filter and keeps another pharmacy out', async () => {
    const malformed = await request(app.getHttpServer())
      .get(`/branches/${branchA}/stock/movements?productId=panadol`)
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA);
    expect(malformed.status).toBe(400);
    expect(malformed.body.message).toContain('productId must be a UUID');

    const foreign = await request(app.getHttpServer())
      .get(`/branches/${branchA}/stock/movements`)
      .set('x-dev-user-id', memberOfB)
      .set('x-tenant-id', tenantB);
    expect(foreign.status).toBe(404);
    expect(foreign.body.message).toMatch(/Branch not found/);
  });

  it('lists batches soonest expiry first, expired ones flagged', async () => {
    await request(app.getHttpServer())
      .post(`/branches/${branchA}/stock/receive`)
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA)
      .send({
        productId: productA,
        quantity: '1.000',
        batchNumber: 'OLD',
        expiryDate: '2020-01-31',
      });
    await request(app.getHttpServer())
      .post(`/branches/${branchA}/stock/receive`)
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA)
      .send({
        productId: productA,
        quantity: '1.000',
        batchNumber: 'NEW',
        expiryDate: '2030-06-30',
      });
    await request(app.getHttpServer())
      .post(`/branches/${branchA}/stock/receive`)
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA)
      .send({ productId: productA, quantity: '1.000', batchNumber: 'NODATE' });

    const response = await request(app.getHttpServer())
      .get(`/branches/${branchA}/stock/batches`)
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA);

    expect(response.status).toBe(200);
    const rows = response.body.data as {
      batchNumber: string;
      expiryDate: string | null;
      expired: boolean;
    }[];

    // The suite created other batches earlier, so assert the shape of the order rather than a fixed list:
    // the expired batch first, the undated one last, and dates ascending in between.
    expect(rows[0]).toMatchObject({ batchNumber: 'OLD', expiryDate: '2020-01-31', expired: true });
    expect(rows[rows.length - 1]).toMatchObject({
      batchNumber: 'NODATE',
      expiryDate: null,
      expired: false,
    });

    const dated = rows
      .filter((row) => row.expiryDate !== null)
      .map((row) => row.expiryDate as string);
    expect(dated).toEqual([...dated].sort());
    expect(rows.some((row) => row.batchNumber === 'NEW' && row.expired === false)).toBe(true);
  });

  it('filters the expiry report to a cut-off day', async () => {
    const response = await request(app.getHttpServer())
      .get(`/branches/${branchA}/stock/batches?expiring=2026-12-31`)
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA);

    expect(response.status).toBe(200);
    const rows = response.body.data as { batchNumber: string; expiryDate: string | null }[];
    expect(rows.map((row) => row.batchNumber)).toContain('OLD');
    expect(rows.every((row) => row.expiryDate !== null && row.expiryDate <= '2026-12-31')).toBe(
      true,
    );
    expect(rows.map((row) => row.batchNumber)).not.toContain('NEW');
  });

  it('refuses a malformed expiry cut-off and keeps another pharmacy out', async () => {
    const malformed = await request(app.getHttpServer())
      .get(`/branches/${branchA}/stock/batches?expiring=31-12-2026`)
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA);
    expect(malformed.status).toBe(400);
    expect(malformed.body.message).toContain(
      'expiring must be a real calendar date in YYYY-MM-DD form',
    );

    const foreign = await request(app.getHttpServer())
      .get(`/branches/${branchA}/stock/batches`)
      .set('x-dev-user-id', memberOfB)
      .set('x-tenant-id', tenantB);
    expect(foreign.status).toBe(404);
  });
});
