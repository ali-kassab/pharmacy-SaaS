import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { TenantContext } from '../tenant/tenant-context';
import { TenantPrismaService } from '../tenant/tenant-prisma.service';
import { parseCreateProduct, parseUpdateProduct } from './products.dto';

export interface ProductView {
  id: string;
  name: string;
  unit: string;
  barcode: string | null;
  medicineId: string | null;
  sellPrice: string;
  isActive: boolean;
  createdAt: Date;
}

const PRODUCT_FIELDS = {
  id: true,
  name: true,
  unit: true,
  barcode: true,
  medicineId: true,
  sellPrice: true,
  isActive: true,
  createdAt: true,
} as const;

function toView(row: {
  id: string;
  name: string;
  unit: string;
  barcode: string | null;
  medicineId: string | null;
  sellPrice: Prisma.Decimal;
  isActive: boolean;
  createdAt: Date;
}): ProductView {
  return { ...row, sellPrice: row.sellPrice.toFixed(4) };
}

@Injectable()
export class ProductsService {
  constructor(
    private readonly tenantPrisma: TenantPrismaService,
    private readonly audit: AuditService,
  ) {}

  async list(tenantId: string): Promise<ProductView[]> {
    const rows = await this.tenantPrisma.run(tenantId, (tx) =>
      tx.product.findMany({
        where: { tenantId },
        orderBy: { createdAt: 'asc' },
        select: PRODUCT_FIELDS,
      }),
    );

    return rows.map(toView);
  }

  async get(tenantId: string, productId: string): Promise<ProductView> {
    const row = await this.tenantPrisma.run(tenantId, (tx) =>
      tx.product.findFirst({ where: { id: productId, tenantId }, select: PRODUCT_FIELDS }),
    );

    if (!row) {
      throw new NotFoundException('Product not found');
    }

    return toView(row);
  }

  async create(context: TenantContext, body: unknown): Promise<ProductView> {
    const input = parseCreateProduct(body);

    return this.tenantPrisma.run(context.tenantId, async (tx) => {
      let row;
      try {
        row = await tx.product.create({
          data: {
            tenantId: context.tenantId,
            name: input.name,
            unit: input.unit,
            sellPrice: input.sellPrice,
            barcode: input.barcode ?? null,
            medicineId: input.medicineId ?? null,
          },
          select: PRODUCT_FIELDS,
        });
      } catch (error) {
        throw this.translateConflict(error, input.name, input.barcode);
      }

      await this.audit.record(
        {
          tenantId: context.tenantId,
          actorUserId: context.userId,
          action: 'product.created',
          entityType: 'product',
          entityId: row.id,
          metadata: { name: row.name, unit: row.unit, sellPrice: row.sellPrice.toFixed(4) },
        },
        tx,
      );

      return toView(row);
    });
  }

  async update(context: TenantContext, productId: string, body: unknown): Promise<ProductView> {
    const input = parseUpdateProduct(body);

    return this.tenantPrisma.run(context.tenantId, async (tx) => {
      const existing = await tx.product.findFirst({
        where: { id: productId, tenantId: context.tenantId },
        select: PRODUCT_FIELDS,
      });

      if (!existing) {
        throw new NotFoundException('Product not found');
      }

      let row;
      try {
        row = await tx.product.update({
          where: { id: productId },
          data: {
            ...(input.name === undefined ? {} : { name: input.name }),
            ...(input.unit === undefined ? {} : { unit: input.unit }),
            ...(input.sellPrice === undefined ? {} : { sellPrice: input.sellPrice }),
            ...(input.barcode === undefined ? {} : { barcode: input.barcode }),
            ...(input.medicineId === undefined ? {} : { medicineId: input.medicineId }),
            ...(input.isActive === undefined ? {} : { isActive: input.isActive }),
          },
          select: PRODUCT_FIELDS,
        });
      } catch (error) {
        throw this.translateConflict(error, input.name, input.barcode ?? undefined);
      }

      const before = toView(existing);
      const after = toView(row);
      const changes: Record<
        string,
        { from: string | boolean | null; to: string | boolean | null }
      > = {};
      for (const field of [
        'name',
        'unit',
        'sellPrice',
        'barcode',
        'medicineId',
        'isActive',
      ] as const) {
        if (before[field] !== after[field]) {
          changes[field] = { from: before[field], to: after[field] };
        }
      }

      await this.audit.record(
        {
          tenantId: context.tenantId,
          actorUserId: context.userId,
          action: 'product.updated',
          entityType: 'product',
          entityId: row.id,
          metadata: { changes },
        },
        tx,
      );

      return after;
    });
  }

  private translateConflict(error: unknown, name?: string, barcode?: string): unknown {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      const target = Array.isArray(error.meta?.target) ? error.meta?.target.join(',') : '';
      if (target.includes('barcode') && barcode) {
        return new ConflictException(`A product with barcode ${barcode} already exists`);
      }
      return new ConflictException(`A product named ${name ?? 'this'} already exists`);
    }
    return error;
  }
}
