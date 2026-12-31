import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { requireDatabaseUrl } from './support/app-role';

/**
 * Counting the shelf. The count records what the books said, what a person counted and the difference, and the
 * difference is applied with a movement so the books are corrected by a record rather than by an edit.
 */
describe('stock takes module (integration)', () => {
  let app: INestApplication;
  let owner: PrismaClient;

  const suffix = randomUUID().slice(0, 8);
  let tenantA: string;
  let tenantB: string;
  let branchA: string;
  let memberOfA: string;
  let memberOfB: string;
  let panadol: string;
  let brufen: string;

  beforeAll(async () => {
    owner = new PrismaClient({ datasourceUrl: requireDatabaseUrl() });

    tenantA = (
      await owner.businessTenant.create({
        data: { name: `Take A ${suffix}`, slug: `take-a-${suffix}` },
      })
    ).id;
    tenantB = (
      await owner.businessTenant.create({
        data: { name: `Take B ${suffix}`, slug: `take-b-${suffix}` },
      })
    ).id;
    branchA = (
      await owner.branch.create({ data: { tenantId: tenantA, name: 'Main', code: 'MAIN' } })
    ).id;
    await owner.branch.create({ data: { tenantId: tenantB, name: 'Main', code: 'MAIN' } });
    memberOfA = (
      await owner.user.create({ data: { email: `take-a-${suffix}@example.test`, fullName: 'A' } })
    ).id;
    memberOfB = (
      await owner.user.create({ data: { email: `take-b-${suffix}@example.test`, fullName: 'B' } })
    ).id;
    panadol = (
      await owner.product.create({
        data: { tenantId: tenantA, name: `Panadol ${suffix}`, unit: 'box', sellPrice: '10.0000' },
      })
    ).id;
    brufen = (
      await owner.product.create({
        data: { tenantId: tenantA, name: `Brufen ${suffix}`, unit: 'box', sellPrice: '12.0000' },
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
    await owner.stockTakeLine.deleteMany({ where: { tenantId: tenants } });
    await owner.stockTake.deleteMany({ where: { tenantId: tenants } });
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

  function read(path: string, tenantId = tenantA, userId = memberOfA) {
    return request(app.getHttpServer())
      .get(path)
      .set('x-dev-user-id', userId)
      .set('x-tenant-id', tenantId);
  }

  async function shelf(productId: string): Promise<string> {
    const row = await owner.stockItem.findUnique({
      where: { branchId_productId: { branchId: branchA, productId } },
    });
    return row ? row.quantity.toFixed(3) : '0.000';
  }

  it('counts the shelf, records the difference and corrects the books', async () => {
    const received = await post(`/branches/${branchA}/stock/receive`).send({
      productId: panadol,
      quantity: '10.000',
    });
    expect(received.status).toBe(201);

    const take = await post(`/branches/${branchA}/stock/takes`).send({
      lines: [
        { productId: panadol, countedQuantity: '8.000' },
        { productId: brufen, countedQuantity: '3.000' },
      ],
      note: 'monthly count',
    });

    expect(take.status).toBe(201);
    expect(take.body.data).toMatchObject({
      lineCount: 2,
      differenceCount: 2,
      // eight counted against ten is two missing, three found against nothing is three found
      netDifference: '1.000',
      note: 'monthly count',
    });
    expect(take.body.data.lines[0]).toMatchObject({
      productId: panadol,
      systemQuantity: '10.000',
      countedQuantity: '8.000',
      difference: '-2.000',
    });
    expect(take.body.data.lines[1]).toMatchObject({
      productId: brufen,
      systemQuantity: '0.000',
      countedQuantity: '3.000',
      difference: '3.000',
    });

    expect(await shelf(panadol)).toBe('8.000');
    expect(await shelf(brufen)).toBe('3.000');

    const movements = await owner.stockMovement.findMany({
      where: { tenantId: tenantA, branchId: branchA, referenceType: 'stock_take' },
      orderBy: { createdAt: 'asc' },
      select: { productId: true, quantityDelta: true, reason: true },
    });
    expect(
      movements.map((row) => [row.productId, row.quantityDelta.toFixed(3), row.reason]),
    ).toEqual([
      [panadol, '-2.000', 'ADJUSTMENT'],
      [brufen, '3.000', 'ADJUSTMENT'],
    ]);
  });

  it('counts one batch, and the shelf total moves with it', async () => {
    const product = await owner.product.create({
      data: { tenantId: tenantA, name: `Batch count ${suffix}`, unit: 'box', sellPrice: '10.0000' },
    });

    for (const batchNumber of ['SOON', 'LATE']) {
      const received = await post(`/branches/${branchA}/stock/receive`).send({
        productId: product.id,
        quantity: '5.000',
        batchNumber,
        expiryDate: batchNumber === 'SOON' ? '2029-01-31' : '2029-06-30',
      });
      expect(received.status).toBe(201);
    }

    const soon = await owner.stockBatch.findUnique({
      where: {
        branchId_productId_batchNumber: {
          branchId: branchA,
          productId: product.id,
          batchNumber: 'SOON',
        },
      },
    });

    const take = await post(`/branches/${branchA}/stock/takes`).send({
      lines: [{ productId: product.id, batchId: soon!.id, countedQuantity: '3.000' }],
    });

    expect(take.status).toBe(201);
    expect(take.body.data.lines[0]).toMatchObject({
      batchNumber: 'SOON',
      systemQuantity: '5.000',
      countedQuantity: '3.000',
      difference: '-2.000',
    });

    const after = await owner.stockBatch.findUnique({ where: { id: soon!.id } });
    expect(after!.quantity.toFixed(3)).toBe('3.000');

    // the shelf total follows the batch: ten on the shelf, two missing from one batch
    expect(await shelf(product.id)).toBe('8.000');

    const movement = await owner.stockMovement.findFirst({
      where: {
        tenantId: tenantA,
        branchId: branchA,
        productId: product.id,
        referenceType: 'stock_take',
      },
    });
    expect(movement!.batchId).toBe(soon!.id);
    expect(movement!.quantityDelta.toFixed(3)).toBe('-2.000');
  });

  it('counts two batches of one product in one count', async () => {
    const product = await owner.product.create({
      data: {
        tenantId: tenantA,
        name: `Two batches ${suffix}`,
        unit: 'box',
        sellPrice: '10.0000',
      },
    });

    for (const batchNumber of ['EARLY', 'LATE']) {
      const received = await post(`/branches/${branchA}/stock/receive`).send({
        productId: product.id,
        quantity: '5.000',
        batchNumber,
        expiryDate: batchNumber === 'EARLY' ? '2029-02-28' : '2029-09-30',
      });
      expect(received.status).toBe(201);
    }

    const batches = await owner.stockBatch.findMany({
      where: { tenantId: tenantA, branchId: branchA, productId: product.id },
      orderBy: { batchNumber: 'asc' },
    });
    expect(batches.map((batch) => batch.batchNumber)).toEqual(['EARLY', 'LATE']);

    const take = await post(`/branches/${branchA}/stock/takes`).send({
      lines: [
        { productId: product.id, batchId: batches[0].id, countedQuantity: '4.000' },
        { productId: product.id, batchId: batches[1].id, countedQuantity: '2.000' },
      ],
    });

    expect(take.status).toBe(201);
    expect(take.body.data.lineCount).toBe(2);
    expect(take.body.data.netDifference).toBe('-4.000');
    expect(
      take.body.data.lines.map((line: { batchNumber: string; difference: string }) => [
        line.batchNumber,
        line.difference,
      ]),
    ).toEqual([
      ['EARLY', '-1.000'],
      ['LATE', '-3.000'],
    ]);

    const after = await owner.stockBatch.findMany({
      where: { productId: product.id },
      orderBy: { batchNumber: 'asc' },
    });
    expect(after.map((batch) => batch.quantity.toFixed(3))).toEqual(['4.000', '2.000']);

    // ten on the shelf, four missing across the two batches
    expect(await shelf(product.id)).toBe('6.000');

    const movements = await owner.stockMovement.findMany({
      where: { productId: product.id, referenceType: 'stock_take' },
    });
    const byBatch = new Map(
      movements.map((row) => [row.batchId, row.quantityDelta.toFixed(3)] as const),
    );
    expect(byBatch.get(batches[0].id)).toBe('-1.000');
    expect(byBatch.get(batches[1].id)).toBe('-3.000');
  });

  it('refuses a count that mixes the shelf with a batch, and one that counts a batch twice', async () => {
    const product = await owner.product.create({
      data: {
        tenantId: tenantA,
        name: `Mixed count ${suffix}`,
        unit: 'box',
        sellPrice: '7.0000',
      },
    });
    const received = await post(`/branches/${branchA}/stock/receive`).send({
      productId: product.id,
      quantity: '6.000',
      batchNumber: 'MIX',
      expiryDate: '2029-03-31',
    });
    expect(received.status).toBe(201);

    const batch = await owner.stockBatch.findUnique({
      where: {
        branchId_productId_batchNumber: {
          branchId: branchA,
          productId: product.id,
          batchNumber: 'MIX',
        },
      },
    });

    const before = await owner.stockTake.count({ where: { tenantId: tenantA } });

    const mixed = await post(`/branches/${branchA}/stock/takes`).send({
      lines: [
        { productId: product.id, countedQuantity: '6.000' },
        { productId: product.id, batchId: batch!.id, countedQuantity: '4.000' },
      ],
    });
    expect(mixed.status).toBe(400);
    expect(mixed.body.message).toContain(
      'lines[1].batchId counts a batch of a product already counted as a whole; count the product or its batches, never both',
    );

    const twice = await post(`/branches/${branchA}/stock/takes`).send({
      lines: [
        { productId: product.id, batchId: batch!.id, countedQuantity: '4.000' },
        { productId: product.id, batchId: batch!.id, countedQuantity: '3.000' },
      ],
    });
    expect(twice.status).toBe(400);
    expect(twice.body.message).toContain('lines[1].batchId repeats a batch already counted');

    // a refused count writes nothing: no take, no movement, the shelf as it was
    expect(await owner.stockTake.count({ where: { tenantId: tenantA } })).toBe(before);
    expect(await shelf(product.id)).toBe('6.000');
  });

  it('refuses a batch count that would take the shelf below zero', async () => {
    const product = await owner.product.create({
      data: {
        tenantId: tenantA,
        name: `Short shelf ${suffix}`,
        unit: 'box',
        sellPrice: '9.0000',
      },
    });
    const received = await post(`/branches/${branchA}/stock/receive`).send({
      productId: product.id,
      quantity: '5.000',
      batchNumber: 'OVER',
      expiryDate: '2029-04-30',
    });
    expect(received.status).toBe(201);

    const batch = await owner.stockBatch.findUnique({
      where: {
        branchId_productId_batchNumber: {
          branchId: branchA,
          productId: product.id,
          batchNumber: 'OVER',
        },
      },
    });

    // the books disagree: the shelf says three while the batch says five
    await owner.stockItem.update({
      where: { branchId_productId: { branchId: branchA, productId: product.id } },
      data: { quantity: '3.000' },
    });

    const before = await owner.stockTake.count({ where: { tenantId: tenantA } });
    const refused = await post(`/branches/${branchA}/stock/takes`).send({
      lines: [{ productId: product.id, batchId: batch!.id, countedQuantity: '0' }],
    });

    expect(refused.status).toBe(409);
    expect(refused.body.message).toContain('would leave the shelf at -2.000');
    expect(refused.body.message).toContain('the batch holds 5.000 and the shelf holds 3.000');

    // nothing was written: no take, the shelf as it was, the batch as it was
    expect(await owner.stockTake.count({ where: { tenantId: tenantA } })).toBe(before);
    expect(await shelf(product.id)).toBe('3.000');
    const batchAfter = await owner.stockBatch.findUnique({ where: { id: batch!.id } });
    expect(batchAfter!.quantity.toFixed(3)).toBe('5.000');
  });

  it('the database refuses a negative shelf and a negative batch', async () => {
    const shelfError = await owner.stockItem
      .updateMany({
        where: { tenantId: tenantA, productId: panadol },
        data: { quantity: '-1.000' },
      })
      .then(() => null)
      .catch((error: Error) => error);
    expect(shelfError).not.toBeNull();
    expect(shelfError!.message).toMatch(/stock_item_quantity_not_negative|check constraint/);

    const product = await owner.product.create({
      data: {
        tenantId: tenantA,
        name: `Negative batch ${suffix}`,
        unit: 'box',
        sellPrice: '3.0000',
      },
    });
    const batch = await owner.stockBatch.create({
      data: {
        tenantId: tenantA,
        branchId: branchA,
        productId: product.id,
        batchNumber: 'NEG',
        quantity: '1.000',
      },
    });

    const batchError = await owner.stockBatch
      .update({ where: { id: batch.id }, data: { quantity: '-1.000' } })
      .then(() => null)
      .catch((error: Error) => error);
    expect(batchError).not.toBeNull();
    expect(batchError!.message).toMatch(/stock_batch_quantity_not_negative|check constraint/);
  });

  it('refuses a batch that is not this product at this branch', async () => {
    const product = await owner.product.create({
      data: {
        tenantId: tenantA,
        name: `Foreign batch ${suffix}`,
        unit: 'box',
        sellPrice: '5.0000',
      },
    });

    const response = await post(`/branches/${branchA}/stock/takes`).send({
      lines: [{ productId: product.id, batchId: randomUUID(), countedQuantity: '1' }],
    });

    expect(response.status).toBe(404);
    expect(response.body.message).toMatch(/is not a batch of/);
  });

  it('reads the count back', async () => {
    const list = await read(
      `/branches/${branchA}/stock/takes/${'00000000-0000-7000-8000-000000000000'}`,
    );
    expect(list.status).toBe(404);

    const created = await post(`/branches/${branchA}/stock/takes`).send({
      lines: [{ productId: panadol, countedQuantity: '8.000' }],
    });
    expect(created.status).toBe(201);
    expect(created.body.data.differenceCount).toBe(0);

    const one = await read(`/branches/${branchA}/stock/takes/${created.body.data.id}`);
    expect(one.status).toBe(200);
    expect(one.body.data.lines[0]).toMatchObject({ difference: '0.000' });
  });

  it('writes no movement when the count matches the books', async () => {
    const before = await owner.stockMovement.count({
      where: { tenantId: tenantA, referenceType: 'stock_take' },
    });

    const take = await post(`/branches/${branchA}/stock/takes`).send({
      lines: [{ productId: panadol, countedQuantity: '8.000' }],
    });
    expect(take.status).toBe(201);

    const after = await owner.stockMovement.count({
      where: { tenantId: tenantA, referenceType: 'stock_take' },
    });
    expect(after).toBe(before);
  });

  it('refuses a product from another pharmacy and a malformed count', async () => {
    const foreign = await post(`/branches/${branchA}/stock/takes`).send({
      lines: [{ productId: randomUUID(), countedQuantity: '1' }],
    });
    expect(foreign.status).toBe(404);

    const bad = await post(`/branches/${branchA}/stock/takes`).send({
      lines: [{ productId: panadol, countedQuantity: 'eight' }],
    });
    expect(bad.status).toBe(400);
    expect(bad.body.message).toContain(
      'lines[0].countedQuantity must be a quantity with at most three decimal places',
    );

    const otherTenant = await post(`/branches/${branchA}/stock/takes`, tenantB, memberOfB).send({
      lines: [{ productId: panadol, countedQuantity: '1' }],
    });
    expect(otherTenant.status).toBe(404);
  });
});
