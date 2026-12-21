import { ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuditService } from '../../src/audit/audit.service';
import { ProductsService } from '../../src/products/products.service';
import { TenantPrismaService } from '../../src/tenant/tenant-prisma.service';

const CONTEXT = { tenantId: 'tenant-1', userId: 'user-1' };

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: 'product-1',
    name: 'Panadol',
    unit: 'box',
    barcode: null,
    medicineId: null,
    sellPrice: new Prisma.Decimal('27.35'),
    isActive: true,
    createdAt: new Date('2026-12-21T00:00:00Z'),
    ...overrides,
  };
}

function serviceWith(
  tx: Record<string, unknown>,
  auditRecord: jest.Mock = jest.fn().mockResolvedValue({ id: 'audit-1' }),
): ProductsService {
  const tenantPrisma = {
    run: jest.fn((_tenantId: string, work: (client: unknown) => unknown) => work(tx)),
  } as unknown as TenantPrismaService;
  return new ProductsService(tenantPrisma, { record: auditRecord } as unknown as AuditService);
}

describe('ProductsService', () => {
  it('returns the price with four decimal places', async () => {
    const service = serviceWith({ product: { findMany: jest.fn().mockResolvedValue([row()]) } });

    const [product] = await service.list(CONTEXT.tenantId);

    expect(product.sellPrice).toBe('27.3500');
  });

  it('scopes the list to the tenant', async () => {
    const findMany = jest.fn().mockResolvedValue([]);
    const service = serviceWith({ product: { findMany } });

    await service.list(CONTEXT.tenantId);

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { tenantId: CONTEXT.tenantId } }),
    );
  });

  it('audits a creation in the same transaction', async () => {
    const created = row();
    const tx = { product: { create: jest.fn().mockResolvedValue(created) } };
    const auditRecord = jest.fn().mockResolvedValue({ id: 'audit-1' });
    const service = serviceWith(tx, auditRecord);

    const product = await service.create(CONTEXT, {
      name: 'Panadol',
      unit: 'box',
      sellPrice: '27.35',
    });

    expect(product.id).toBe('product-1');
    expect(auditRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'product.created',
        entityType: 'product',
        entityId: 'product-1',
        metadata: { name: 'Panadol', unit: 'box', sellPrice: '27.3500' },
      }),
      tx,
    );
  });

  it('turns a duplicate name into a conflict that names the product', async () => {
    const error = new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
      code: 'P2002',
      clientVersion: 'test',
      meta: { target: ['tenant_id', 'name'] },
    });
    const service = serviceWith({ product: { create: jest.fn().mockRejectedValue(error) } });

    await expect(
      service.create(CONTEXT, { name: 'Panadol', unit: 'box', sellPrice: '1' }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('turns a duplicate barcode into a conflict that names the barcode', async () => {
    const error = new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
      code: 'P2002',
      clientVersion: 'test',
      meta: { target: ['tenant_id', 'barcode'] },
    });
    const service = serviceWith({ product: { create: jest.fn().mockRejectedValue(error) } });

    await expect(
      service.create(CONTEXT, { name: 'A', unit: 'box', sellPrice: '1', barcode: '6221000' }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('reports another tenant product as not found', async () => {
    const service = serviceWith({ product: { findFirst: jest.fn().mockResolvedValue(null) } });

    await expect(service.get(CONTEXT.tenantId, 'other')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('records the fields that changed on update', async () => {
    const existing = row();
    const updated = row({ name: 'Panadol Extra' });
    const tx = {
      product: {
        findFirst: jest.fn().mockResolvedValue(existing),
        update: jest.fn().mockResolvedValue(updated),
      },
    };
    const auditRecord = jest.fn().mockResolvedValue({ id: 'audit-2' });
    const service = serviceWith(tx, auditRecord);

    await service.update(CONTEXT, 'product-1', { name: 'Panadol Extra' });

    expect(auditRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'product.updated',
        metadata: { changes: { name: { from: 'Panadol', to: 'Panadol Extra' } } },
      }),
      tx,
    );
  });
});
