import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { applicationRoleUrl, requireDatabaseUrl } from './support/app-role';

/**
 * The medicine catalogue is global reference data (section 4): platform-wide, shared by every
 * tenant, and therefore carrying no tenant_id and no Row-Level Security. These tests pin that
 * down, so a later change that quietly tenant-scopes the catalogue fails here.
 */
describe('medicine catalogue (integration)', () => {
  let owner: PrismaClient;
  let app: PrismaClient;

  const suffix = randomUUID().slice(0, 8);
  let categoryId: string;
  let medicineId: string;

  beforeAll(async () => {
    const databaseUrl = requireDatabaseUrl();
    owner = new PrismaClient({ datasourceUrl: databaseUrl });
    app = new PrismaClient({ datasourceUrl: applicationRoleUrl(databaseUrl) });

    const category = await owner.medicineCategory.create({
      data: { name: `Analgesics ${suffix}` },
    });
    categoryId = category.id;

    const medicine = await owner.medicine.create({
      data: {
        brandName: `Panadol ${suffix}`,
        activeIngredient: 'Paracetamol',
        manufacturer: 'GSK',
        strength: '500 mg',
        dosageForm: 'Tablet',
        barcode: `6221000${suffix}`,
        categoryId,
      },
    });
    medicineId = medicine.id;
  });

  afterAll(async () => {
    await owner.medicine.deleteMany({ where: { id: medicineId } });
    await owner.medicineCategory.deleteMany({ where: { id: categoryId } });
    await owner.$disconnect();
    await app.$disconnect();
  });

  it('stores the attributes section 8 names for a product', async () => {
    const medicine = await owner.medicine.findUniqueOrThrow({ where: { id: medicineId } });

    expect(medicine).toMatchObject({
      activeIngredient: 'Paracetamol',
      manufacturer: 'GSK',
      strength: '500 mg',
      dosageForm: 'Tablet',
      categoryId,
    });
  });

  it('rejects a duplicate barcode', async () => {
    const existing = await owner.medicine.findUniqueOrThrow({ where: { id: medicineId } });

    await expect(
      owner.medicine.create({
        data: {
          brandName: 'Another brand',
          activeIngredient: 'Paracetamol',
          manufacturer: 'Other',
          strength: '500 mg',
          dosageForm: 'Tablet',
          barcode: existing.barcode,
        },
      }),
    ).rejects.toMatchObject({ code: 'P2002' });
  });

  it('rejects a duplicate category name', async () => {
    await expect(
      owner.medicineCategory.create({ data: { name: `Analgesics ${suffix}` } }),
    ).rejects.toMatchObject({ code: 'P2002' });
  });

  it('refuses to delete a category that still has medicines', async () => {
    await expect(
      owner.medicineCategory.delete({ where: { id: categoryId } }),
    ).rejects.toMatchObject({ code: 'P2003' });
  });

  it('is readable by the application role without any tenant context, because it is global', async () => {
    const rows = await app.$transaction((tx) =>
      tx.medicine.findMany({ where: { id: medicineId } }),
    );

    expect(rows).toHaveLength(1);
  });

  it('carries no tenant_id column, so the catalogue cannot drift into tenant scope', async () => {
    const sql =
      "SELECT column_name FROM information_schema.columns WHERE table_name IN ('medicine', 'medicine_category')";
    const columns = await owner.$queryRawUnsafe<{ column_name: string }[]>(sql);

    expect(columns.map((column) => column.column_name)).not.toContain('tenant_id');
  });
});
