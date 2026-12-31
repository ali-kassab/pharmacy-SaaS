import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { requireDatabaseUrl } from './support/app-role';

/**
 * The shelf against its batches. A shelf row is the total and its batch rows are the boxes it is made of, so a
 * disagreement means one side was written without the other, and this reading is how a pharmacist sees it.
 */
describe('stock reconciliation (integration)', () => {
  let app: INestApplication;
  let owner: PrismaClient;

  const suffix = randomUUID().slice(0, 8);
  let tenantA: string;
  let tenantB: string;
  let branchA: string;
  let branchB: string;
  let memberOfA: string;
  let memberOfB: string;

  let matched: string;
  let shortShelf: string;
  let unbatched: string;
  let batchOnly: string;

  beforeAll(async () => {
    owner = new PrismaClient({ datasourceUrl: requireDatabaseUrl() });

    tenantA = (
      await owner.businessTenant.create({
        data: { name: `Recon A ${suffix}`, slug: `recon-a-${suffix}` },
      })
    ).id;
    tenantB = (
      await owner.businessTenant.create({
        data: { name: `Recon B ${suffix}`, slug: `recon-b-${suffix}` },
      })
    ).id;
    branchA = (
      await owner.branch.create({ data: { tenantId: tenantA, name: 'Main', code: 'MAIN' } })
    ).id;
    branchB = (
      await owner.branch.create({ data: { tenantId: tenantB, name: 'Main', code: 'MAIN' } })
    ).id;
    memberOfA = (
      await owner.user.create({ data: { email: `recon-a-${suffix}@example.test`, fullName: 'A' } })
    ).id;
    memberOfB = (
      await owner.user.create({ data: { email: `recon-b-${suffix}@example.test`, fullName: 'B' } })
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

  async function product(name: string): Promise<string> {
    const created = await owner.product.create({
      data: { tenantId: tenantA, name: `${name} ${suffix}`, unit: 'box', sellPrice: '10.0000' },
    });
    return created.id;
  }

  it('lists the products whose shelf and batches disagree, biggest first', async () => {
    matched = await product('Recon matched');
    shortShelf = await product('Recon short shelf');
    unbatched = await product('Recon unbatched');
    batchOnly = await product('Recon batch only');

    const received = [
      await post(`/branches/${branchA}/stock/receive`).send({
        productId: matched,
        quantity: '10.000',
        batchNumber: 'MATCH',
        expiryDate: '2029-05-31',
      }),
      await post(`/branches/${branchA}/stock/receive`).send({
        productId: shortShelf,
        quantity: '5.000',
        batchNumber: 'SHORT',
        expiryDate: '2029-07-31',
      }),
      await post(`/branches/${branchA}/stock/receive`).send({
        productId: unbatched,
        quantity: '4.000',
      }),
    ];
    for (const response of received) {
      expect(response.status).toBe(201);
    }

    // the books disagree: the shelf says seven while the one batch says five
    await owner.stockItem.update({
      where: { branchId_productId: { branchId: branchA, productId: shortShelf } },
      data: { quantity: '7.000' },
    });
    // a batch with no shelf row at all, which reads as a shelf of zero against three in the batch
    await owner.stockBatch.create({
      data: {
        tenantId: tenantA,
        branchId: branchA,
        productId: batchOnly,
        batchNumber: 'ORPHAN',
        quantity: '3.000',
      },
    });

    const response = await read(`/branches/${branchA}/stock/reconciliation`);

    expect(response.status).toBe(200);
    expect(response.body.data).toMatchObject({
      branchId: branchA,
      productsChecked: 4,
      mismatchCount: 3,
      truncated: false,
    });
    expect(
      response.body.data.rows.map(
        (row: { productName: string; difference: string; batchCount: number }) => [
          row.productName,
          row.difference,
          row.batchCount,
        ],
      ),
    ).toEqual([
      [`Recon unbatched ${suffix}`, '4.000', 0],
      [`Recon batch only ${suffix}`, '-3.000', 1],
      [`Recon short shelf ${suffix}`, '2.000', 1],
    ]);
    expect(response.body.data.rows[0]).toMatchObject({
      productId: unbatched,
      shelfQuantity: '4.000',
      batchQuantity: '0.000',
      unit: 'box',
    });
    expect(response.body.data.rows[2]).toMatchObject({
      shelfQuantity: '7.000',
      batchQuantity: '5.000',
    });
  });

  it('cuts the page and says it did', async () => {
    const response = await read(`/branches/${branchA}/stock/reconciliation?limit=2`);

    expect(response.status).toBe(200);
    expect(response.body.data.mismatchCount).toBe(3);
    expect(response.body.data.truncated).toBe(true);
    expect(response.body.data.rows).toHaveLength(2);
  });

  it('reads a branch with nothing on it as no disagreement', async () => {
    const response = await read(`/branches/${branchB}/stock/reconciliation`, tenantB, memberOfB);

    expect(response.status).toBe(200);
    expect(response.body.data).toMatchObject({
      productsChecked: 0,
      mismatchCount: 0,
      truncated: false,
      rows: [],
    });
  });

  it('refuses a branch that is not this pharmacy, and a bad page size', async () => {
    const foreign = await read(`/branches/${branchB}/stock/reconciliation`);
    expect(foreign.status).toBe(404);

    const unknown = await read(`/branches/${randomUUID()}/stock/reconciliation`);
    expect(unknown.status).toBe(404);

    const badLimit = await read(`/branches/${branchA}/stock/reconciliation?limit=0`);
    expect(badLimit.status).toBe(400);
    expect(badLimit.body.message).toContain('limit must be a whole number between 1 and 500');
  });
});
