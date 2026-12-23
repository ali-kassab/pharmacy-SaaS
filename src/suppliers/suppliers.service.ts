import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { TenantContext } from '../tenant/tenant-context';
import { TenantPrismaService } from '../tenant/tenant-prisma.service';
import { parseCreateSupplier, parseUpdateSupplier } from './suppliers.dto';

export interface SupplierView {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  note: string | null;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const SUPPLIER_FIELDS = {
  id: true,
  name: true,
  phone: true,
  email: true,
  note: true,
  isActive: true,
  createdAt: true,
  updatedAt: true,
} as const;

/**
 * Suppliers of one pharmacy.
 *
 * A supplier belongs to one business and is never shared: two pharmacies may buy from the same
 * company and neither sees the other's terms or history. The name is how the counter refers to the
 * supplier, so the same name twice in one pharmacy is a conflict rather than a duplicate row, while
 * the same name in another pharmacy is that pharmacy's business.
 *
 * A supplier is never deleted either. It is switched off with `isActive`, because purchase orders
 * already point at it and a deleted supplier would leave their history unreadable.
 */
@Injectable()
export class SuppliersService {
  constructor(
    private readonly tenantPrisma: TenantPrismaService,
    private readonly audit: AuditService,
  ) {}

  async list(tenantId: string): Promise<SupplierView[]> {
    return this.tenantPrisma.run(tenantId, (tx) =>
      tx.supplier.findMany({
        where: { tenantId },
        orderBy: [{ name: 'asc' }, { createdAt: 'asc' }],
        select: SUPPLIER_FIELDS,
      }),
    );
  }

  async get(tenantId: string, supplierId: string): Promise<SupplierView> {
    const row = await this.tenantPrisma.run(tenantId, (tx) =>
      tx.supplier.findFirst({ where: { id: supplierId, tenantId }, select: SUPPLIER_FIELDS }),
    );

    if (!row) {
      throw new NotFoundException('Supplier not found');
    }

    return row;
  }

  async create(context: TenantContext, body: unknown): Promise<SupplierView> {
    const input = parseCreateSupplier(body);

    return this.tenantPrisma.run(context.tenantId, async (tx) => {
      let row: SupplierView;
      try {
        row = await tx.supplier.create({
          data: {
            tenantId: context.tenantId,
            name: input.name,
            phone: input.phone ?? null,
            email: input.email ?? null,
            note: input.note ?? null,
          },
          select: SUPPLIER_FIELDS,
        });
      } catch (error) {
        throw this.translateConflict(error, input.name);
      }

      await this.audit.record(
        {
          tenantId: context.tenantId,
          actorUserId: context.userId,
          action: 'supplier.created',
          entityType: 'supplier',
          entityId: row.id,
          // The name identifies the supplier in the log; the phone and the email are contact details
          // that a reader of the audit log does not need.
          metadata: { name: row.name },
        },
        tx,
      );

      return row;
    });
  }

  async update(context: TenantContext, supplierId: string, body: unknown): Promise<SupplierView> {
    const input = parseUpdateSupplier(body);

    return this.tenantPrisma.run(context.tenantId, async (tx) => {
      const existing = await tx.supplier.findFirst({
        where: { id: supplierId, tenantId: context.tenantId },
        select: SUPPLIER_FIELDS,
      });

      if (!existing) {
        throw new NotFoundException('Supplier not found');
      }

      let row: SupplierView;
      try {
        row = await tx.supplier.update({
          where: { id: supplierId },
          data: {
            ...(input.name === undefined ? {} : { name: input.name }),
            ...(input.phone === undefined ? {} : { phone: input.phone }),
            ...(input.email === undefined ? {} : { email: input.email }),
            ...(input.note === undefined ? {} : { note: input.note }),
            ...(input.isActive === undefined ? {} : { isActive: input.isActive }),
          },
          select: SUPPLIER_FIELDS,
        });
      } catch (error) {
        throw this.translateConflict(error, input.name ?? existing.name);
      }

      // Which fields changed, never their values.
      const changes = (['name', 'phone', 'email', 'note', 'isActive'] as const).filter(
        (field) => existing[field] !== row[field],
      );

      await this.audit.record(
        {
          tenantId: context.tenantId,
          actorUserId: context.userId,
          action: 'supplier.updated',
          entityType: 'supplier',
          entityId: row.id,
          metadata: { changed: changes },
        },
        tx,
      );

      return row;
    });
  }

  private translateConflict(error: unknown, name: string): unknown {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      return new ConflictException(`A supplier named ${name} already exists`);
    }
    return error;
  }
}
