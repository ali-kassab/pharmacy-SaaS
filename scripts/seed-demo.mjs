/**
 * Seeds one demo pharmacy so the API has something to show.
 *
 * It creates a tenant called Demo Pharmacy, two branches, two staff members with roles, a supplier, two customers and
 * seven products with stock in batches, including one batch that has expired and one that expires soon, because those
 * are the readings a pharmacy actually looks at.
 *
 * It writes with the owner connection, the same one migrations use, because it is setting up a pharmacy rather than
 * acting as one. Running it twice does nothing the second time: the tenant is found by its slug and the ids are printed
 * again.
 *
 *   node scripts/seed-demo.mjs
 *
 * Then the ids it prints go in the two headers every tenant route needs:
 *   x-dev-user-id: <userId>
 *   x-tenant-id: <tenantId>
 */
import { PrismaClient } from '@prisma/client';

const SLUG = 'demo-pharmacy';

async function main() {
  const prisma = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL });

  const existing = await prisma.businessTenant.findUnique({ where: { slug: SLUG } });
  if (existing) {
    const user = await prisma.user.findUnique({
      where: { email: 'mona@demo.pharmacy' },
      select: { id: true },
    });
    const branch = await prisma.branch.findFirst({
      where: { tenantId: existing.id, code: 'ZAM' },
      select: { id: true },
    });
    console.log(
      JSON.stringify(
        {
          seeded: false,
          note: 'Demo Pharmacy already exists; nothing was written.',
          tenantId: existing.id,
          userId: user ? user.id : null,
          branchId: branch ? branch.id : null,
        },
        null,
        2,
      ),
    );
    await prisma.$disconnect();
    return;
  }

  const tenant = await prisma.businessTenant.create({
    data: { name: 'Demo Pharmacy', slug: SLUG },
  });

  const mona = await prisma.user.create({
    data: { email: 'mona@demo.pharmacy', fullName: 'Dr. Mona Fahmy' },
  });
  const karim = await prisma.user.create({
    data: { email: 'karim@demo.pharmacy', fullName: 'Karim Adel' },
  });

  const monaMembership = await prisma.membership.create({
    data: { tenantId: tenant.id, userId: mona.id, status: 'ACTIVE' },
  });
  const karimMembership = await prisma.membership.create({
    data: { tenantId: tenant.id, userId: karim.id, status: 'ACTIVE' },
  });

  const ownerRole = await prisma.role.create({
    data: { tenantId: tenant.id, name: 'Owner', description: 'Runs the pharmacy' },
  });
  const cashierRole = await prisma.role.create({
    data: { tenantId: tenant.id, name: 'Cashier', description: 'Works the counter' },
  });
  await prisma.membershipRole.createMany({
    data: [
      { tenantId: tenant.id, membershipId: monaMembership.id, roleId: ownerRole.id },
      { tenantId: tenant.id, membershipId: karimMembership.id, roleId: cashierRole.id },
    ],
  });

  const zamalek = await prisma.branch.create({
    data: { tenantId: tenant.id, name: 'Zamalek', code: 'ZAM' },
  });
  const dokki = await prisma.branch.create({
    data: { tenantId: tenant.id, name: 'Dokki', code: 'DOK' },
  });

  await prisma.membershipBranch.createMany({
    data: [
      { tenantId: tenant.id, membershipId: monaMembership.id, branchId: zamalek.id },
      { tenantId: tenant.id, membershipId: monaMembership.id, branchId: dokki.id },
      { tenantId: tenant.id, membershipId: karimMembership.id, branchId: zamalek.id },
    ],
  });

  await prisma.supplier.create({
    data: {
      tenantId: tenant.id,
      name: 'Nile Medical Supply',
      phone: '+20223456789',
      email: 'orders@nilemedical.example',
    },
  });

  await prisma.customer.createMany({
    data: [
      { tenantId: tenant.id, name: 'Hoda Salem', phone: '+201001234567' },
      { tenantId: tenant.id, name: 'Amr Zaki', phone: '+201009876543' },
    ],
  });

  // Seven products, priced the way a neighbourhood pharmacy prices them. The prices are the demo's own and mean
  // nothing clinical: this repository holds no medical data and gives no advice.
  const catalogue = [
    { name: 'Panadol 500mg, 24 tablets', unit: 'box', sellPrice: '35.0000' },
    { name: 'Augmentin 1g, 14 tablets', unit: 'box', sellPrice: '148.0000' },
    { name: 'Brufen 400mg, 20 tablets', unit: 'box', sellPrice: '42.0000' },
    { name: 'Ventolin inhaler 100mcg', unit: 'inhaler', sellPrice: '96.5000' },
    { name: 'Normal saline 0.9%, 500ml', unit: 'bottle', sellPrice: '18.0000' },
    { name: 'Omeprazole 20mg, 14 capsules', unit: 'box', sellPrice: '57.2500' },
    { name: 'Vitamin D3 50000 IU, 8 capsules', unit: 'box', sellPrice: '63.0000' },
  ];

  const products = [];
  for (const item of catalogue) {
    products.push(
      await prisma.product.create({
        data: { tenantId: tenant.id, name: item.name, unit: item.unit, sellPrice: item.sellPrice },
      }),
    );
  }

  // Stock in batches. The first batch is already expired and the second expires within a month: both are on the shelf
  // because they were received while they were good, which is how an expiry problem actually arrives.
  const stock = [
    {
      index: 0,
      branch: zamalek,
      batchNumber: 'PN-2411',
      expiryDate: '2026-11-30',
      quantity: '12.000',
    },
    {
      index: 0,
      branch: zamalek,
      batchNumber: 'PN-2705',
      expiryDate: '2027-05-31',
      quantity: '40.000',
    },
    {
      index: 1,
      branch: zamalek,
      batchNumber: 'AG-2612',
      expiryDate: '2027-01-31',
      quantity: '8.000',
    },
    {
      index: 2,
      branch: zamalek,
      batchNumber: 'BR-2708',
      expiryDate: '2027-08-31',
      quantity: '25.000',
    },
    {
      index: 3,
      branch: zamalek,
      batchNumber: 'VT-2703',
      expiryDate: '2027-03-31',
      quantity: '6.000',
    },
    {
      index: 4,
      branch: zamalek,
      batchNumber: 'NS-2709',
      expiryDate: '2027-09-30',
      quantity: '30.000',
    },
    {
      index: 5,
      branch: zamalek,
      batchNumber: 'OM-2706',
      expiryDate: '2027-06-30',
      quantity: '18.000',
    },
    {
      index: 0,
      branch: dokki,
      batchNumber: 'PN-2705',
      expiryDate: '2027-05-31',
      quantity: '15.000',
    },
    {
      index: 6,
      branch: dokki,
      batchNumber: 'VD-2704',
      expiryDate: '2027-04-30',
      quantity: '9.000',
    },
  ];

  const shelf = new Map();
  for (const row of stock) {
    const product = products[row.index];
    const key = `${row.branch.id}:${product.id}`;
    shelf.set(key, shelf.has(key) ? shelf.get(key) + Number(row.quantity) : Number(row.quantity));

    await prisma.stockBatch.create({
      data: {
        tenantId: tenant.id,
        branchId: row.branch.id,
        productId: product.id,
        batchNumber: row.batchNumber,
        expiryDate: row.expiryDate === null ? null : new Date(`${row.expiryDate}T00:00:00.000Z`),
        quantity: row.quantity,
      },
    });
  }

  // The shelf total is the sum of its batches, which is what the reconciliation reading checks.
  for (const [key, quantity] of shelf) {
    const [branchId, productId] = key.split(':');
    await prisma.stockItem.create({
      data: {
        tenantId: tenant.id,
        branchId,
        productId,
        quantity: quantity.toFixed(3),
      },
    });
  }

  console.log(
    JSON.stringify(
      {
        seeded: true,
        tenantId: tenant.id,
        userId: mona.id,
        cashierUserId: karim.id,
        branchId: zamalek.id,
        secondBranchId: dokki.id,
        products: products.length,
        batches: stock.length,
      },
      null,
      2,
    ),
  );

  await prisma.$disconnect();
}

main().catch(async (error) => {
  console.error(error);
  process.exitCode = 1;
});
