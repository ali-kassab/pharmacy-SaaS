import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { DISPLAY_TIME_ZONE } from '../common/date-window';
import { localDateText } from '../common/zoned-time';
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

export interface SupplierOpenOrderView {
  id: string;
  branchId: string;
  branchName: string;
  status: string;
  orderedAt: Date | null;
  expectedAt: Date | null;
  lineCount: number;
  total: string;
}

export interface SupplierCurrentPriceView {
  productId: string;
  productName: string;
  unitCost: string;
  quotedOn: Date;
  validUntil: Date | null;
}

export interface SupplierOverviewView {
  supplier: SupplierView;
  openOrders: {
    orderCount: number;
    total: string;
    orders: SupplierOpenOrderView[];
  };
  currentPrices: SupplierCurrentPriceView[];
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

  /**
   * One supplier as a buyer sees it before calling them: who they are, what the pharmacy still has on the way
   * from them, and what they currently want for each product they have quoted.
   *
   * Open orders are the ones sent and not yet fully received, the same rule the purchasing readings use.
   * Current prices are the quotes that have not expired, read against the display timezone so a quote valid
   * until today lasts the rest of the local day.
   */
  async overview(tenantId: string, supplierId: string): Promise<SupplierOverviewView> {
    const today = localDateText(new Date(), DISPLAY_TIME_ZONE);

    return this.tenantPrisma.run(tenantId, async (tx) => {
      const supplier = await tx.supplier.findFirst({
        where: { id: supplierId, tenantId },
        select: SUPPLIER_FIELDS,
      });
      if (!supplier) {
        throw new NotFoundException('Supplier not found');
      }

      const orders = await tx.purchaseOrder.findMany({
        where: {
          tenantId,
          supplierId,
          status: { in: ['ORDERED', 'PARTIALLY_RECEIVED'] },
        },
        orderBy: { orderedAt: 'asc' },
        select: {
          id: true,
          branchId: true,
          status: true,
          orderedAt: true,
          expectedAt: true,
          branch: { select: { name: true } },
          lines: { select: { lineTotal: true } },
        },
      });

      const prices = await tx.supplierPriceQuote.findMany({
        where: {
          tenantId,
          supplierId,
          OR: [{ validUntil: null }, { validUntil: { gte: new Date(`${today}T00:00:00.000Z`) } }],
        },
        orderBy: [{ quotedOn: 'desc' }],
        select: {
          productId: true,
          unitCost: true,
          quotedOn: true,
          validUntil: true,
          product: { select: { name: true } },
        },
      });

      let openTotal = new Prisma.Decimal(0);
      const openOrders = orders.map((order) => {
        const total = order.lines.reduce(
          (sum, line) => sum.plus(line.lineTotal),
          new Prisma.Decimal(0),
        );
        openTotal = openTotal.plus(total);
        return {
          id: order.id,
          branchId: order.branchId,
          branchName: order.branch.name,
          status: order.status,
          orderedAt: order.orderedAt,
          expectedAt: order.expectedAt,
          lineCount: order.lines.length,
          total: total.toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP).toFixed(2),
        };
      });

      // The newest quote per product is the one that stands: an older quote for the same product is history.
      const seen = new Set<string>();
      const currentPrices: SupplierCurrentPriceView[] = [];
      for (const price of prices) {
        if (seen.has(price.productId)) {
          continue;
        }
        seen.add(price.productId);
        currentPrices.push({
          productId: price.productId,
          productName: price.product.name,
          unitCost: price.unitCost.toFixed(4),
          quotedOn: price.quotedOn,
          validUntil: price.validUntil,
        });
      }
      currentPrices.sort((left, right) => left.productName.localeCompare(right.productName));

      return {
        supplier,
        openOrders: {
          orderCount: openOrders.length,
          total: openTotal.toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP).toFixed(2),
          orders: openOrders,
        },
        currentPrices,
      };
    });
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
