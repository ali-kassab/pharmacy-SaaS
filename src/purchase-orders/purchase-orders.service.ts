import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { TenantPrismaService } from '../tenant/tenant-prisma.service';
import { parseCreatePurchaseOrder, parseListPurchaseOrdersQuery } from './purchase-orders.dto';

export interface PurchaseOrderSummaryView {
  id: string;
  branchId: string;
  supplierId: string;
  supplierName: string;
  status: string;
  orderedAt: Date | null;
  expectedAt: Date | null;
  lineCount: number;
  total: string;
  createdAt: Date;
}

export interface PurchaseOrderLineView {
  productId: string;
  productName: string;
  quantity: string;
  unitCost: string;
  lineTotal: string;
}

export interface PurchaseOrderView {
  id: string;
  branchId: string;
  supplierId: string;
  supplierName: string;
  status: string;
  orderedAt: Date | null;
  expectedAt: Date | null;
  note: string | null;
  total: string;
  createdAt: Date;
  lines: PurchaseOrderLineView[];
}

/** Money is rounded to the cent with half-up, the convention a pharmacy's books use. */
const MONEY = Prisma.Decimal.ROUND_HALF_UP;

function toMoney(value: Prisma.Decimal): Prisma.Decimal {
  return value.toDecimalPlaces(2, MONEY);
}

/**
 * Purchase orders of one branch: what the pharmacy is buying, from whom, and at what cost.
 *
 * A new order is always a draft. It has no ordered date, because nothing has been sent to the
 * supplier yet, and sending it is a later task with its own rules. A draft is cancelled rather than
 * deleted, which is why the application role holds no DELETE grant on these tables.
 *
 * The line total is computed here from the quantity and the unit cost the client sent. The cost is
 * not taken from the product record, because a product stores what it sells for, not what it costs.
 */
@Injectable()
export class PurchaseOrdersService {
  constructor(
    private readonly tenantPrisma: TenantPrismaService,
    private readonly audit: AuditService,
  ) {}

  async list(
    tenantId: string,
    branchId: string,
    query: unknown,
  ): Promise<PurchaseOrderSummaryView[]> {
    const { limit } = parseListPurchaseOrdersQuery(query);

    return this.tenantPrisma.run(tenantId, async (tx) => {
      await this.assertBranch(tx, tenantId, branchId);

      const rows = await tx.purchaseOrder.findMany({
        where: { tenantId, branchId },
        orderBy: { createdAt: 'desc' },
        take: limit,
        select: {
          id: true,
          branchId: true,
          supplierId: true,
          status: true,
          orderedAt: true,
          expectedAt: true,
          createdAt: true,
          supplier: { select: { name: true } },
          lines: { select: { lineTotal: true } },
        },
      });

      return rows.map((row) => ({
        id: row.id,
        branchId: row.branchId,
        supplierId: row.supplierId,
        supplierName: row.supplier.name,
        status: row.status,
        orderedAt: row.orderedAt,
        expectedAt: row.expectedAt,
        lineCount: row.lines.length,
        total: toMoney(
          row.lines.reduce((sum, line) => sum.plus(line.lineTotal), new Prisma.Decimal(0)),
        ).toFixed(2),
        createdAt: row.createdAt,
      }));
    });
  }

  async get(tenantId: string, branchId: string, orderId: string): Promise<PurchaseOrderView> {
    return this.tenantPrisma.run(tenantId, async (tx) => {
      await this.assertBranch(tx, tenantId, branchId);

      const order = await tx.purchaseOrder.findFirst({
        where: { id: orderId, tenantId, branchId },
        select: {
          id: true,
          branchId: true,
          supplierId: true,
          status: true,
          orderedAt: true,
          expectedAt: true,
          note: true,
          createdAt: true,
          supplier: { select: { name: true } },
          lines: {
            select: {
              productId: true,
              quantity: true,
              unitCost: true,
              lineTotal: true,
              product: { select: { name: true } },
            },
            orderBy: { product: { name: 'asc' } },
          },
        },
      });

      if (!order) {
        throw new NotFoundException('Purchase order not found');
      }

      return {
        id: order.id,
        branchId: order.branchId,
        supplierId: order.supplierId,
        supplierName: order.supplier.name,
        status: order.status,
        orderedAt: order.orderedAt,
        expectedAt: order.expectedAt,
        note: order.note,
        total: toMoney(
          order.lines.reduce((sum, line) => sum.plus(line.lineTotal), new Prisma.Decimal(0)),
        ).toFixed(2),
        createdAt: order.createdAt,
        lines: order.lines.map((line) => ({
          productId: line.productId,
          productName: line.product.name,
          quantity: line.quantity.toFixed(3),
          unitCost: line.unitCost.toFixed(4),
          lineTotal: line.lineTotal.toFixed(2),
        })),
      };
    });
  }

  async create(
    tenantId: string,
    actorUserId: string,
    branchId: string,
    body: unknown,
  ): Promise<PurchaseOrderView> {
    const input = parseCreatePurchaseOrder(body);

    return this.tenantPrisma.run(tenantId, async (tx) => {
      await this.assertBranch(tx, tenantId, branchId);

      const supplier = await tx.supplier.findFirst({
        where: { id: input.supplierId, tenantId },
        select: { id: true, name: true, isActive: true },
      });
      if (!supplier) {
        throw new NotFoundException('Supplier not found');
      }
      if (!supplier.isActive) {
        throw new ConflictException(`Supplier is switched off: ${supplier.name}`);
      }

      const productIds = input.lines.map((line) => line.productId);
      const products = await tx.product.findMany({
        where: { tenantId, id: { in: productIds } },
        select: { id: true, name: true },
      });
      const byId = new Map(products.map((product) => [product.id, product]));

      const priced = input.lines.map((line) => {
        const product = byId.get(line.productId);
        if (!product) {
          throw new NotFoundException('Product not found in this pharmacy');
        }
        const quantity = new Prisma.Decimal(line.quantity);
        const unitCost = new Prisma.Decimal(line.unitCost);
        return {
          productId: product.id,
          productName: product.name,
          quantity,
          unitCost,
          lineTotal: toMoney(quantity.mul(unitCost)),
        };
      });

      const order = await tx.purchaseOrder.create({
        data: {
          tenantId,
          branchId,
          supplierId: supplier.id,
          status: 'DRAFT',
          expectedAt: input.expectedAt ?? null,
          note: input.note ?? null,
          createdBy: actorUserId,
        },
        select: { id: true, status: true, createdAt: true },
      });

      await tx.purchaseOrderLine.createMany({
        data: priced.map((line) => ({
          tenantId,
          purchaseOrderId: order.id,
          productId: line.productId,
          quantity: line.quantity,
          unitCost: line.unitCost,
          lineTotal: line.lineTotal,
        })),
      });

      const total = toMoney(
        priced.reduce((sum, line) => sum.plus(line.lineTotal), new Prisma.Decimal(0)),
      );

      await this.audit.record(
        {
          tenantId,
          actorUserId,
          branchId,
          action: 'purchase_order.created',
          entityType: 'purchase_order',
          entityId: order.id,
          metadata: {
            supplierName: supplier.name,
            lineCount: priced.length,
            total: total.toFixed(2),
          },
        },
        tx,
      );

      return {
        id: order.id,
        branchId,
        supplierId: supplier.id,
        supplierName: supplier.name,
        status: order.status,
        orderedAt: null,
        expectedAt: input.expectedAt ?? null,
        note: input.note ?? null,
        total: total.toFixed(2),
        createdAt: order.createdAt,
        lines: priced
          .slice()
          .sort((left, right) => (left.productName < right.productName ? -1 : 1))
          .map((line) => ({
            productId: line.productId,
            productName: line.productName,
            quantity: line.quantity.toFixed(3),
            unitCost: line.unitCost.toFixed(4),
            lineTotal: line.lineTotal.toFixed(2),
          })),
      };
    });
  }

  private async assertBranch(
    tx: Prisma.TransactionClient,
    tenantId: string,
    branchId: string,
  ): Promise<void> {
    const branch = await tx.branch.findFirst({
      where: { id: branchId, tenantId },
      select: { id: true },
    });
    if (!branch) {
      throw new NotFoundException('Branch not found');
    }
  }
}
