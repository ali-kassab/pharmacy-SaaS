import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { TenantPrismaService } from '../tenant/tenant-prisma.service';
import {
  parseCreatePurchaseOrder,
  parseListPurchaseOrdersQuery,
  parseReplacePurchaseOrderLines,
} from './purchase-orders.dto';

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

export interface OpenOrdersBySupplierView {
  supplierId: string;
  supplierName: string;
  orderCount: number;
  total: string;
  oldestOrderedAt: Date | null;
  earliestExpectedAt: Date | null;
}

export interface OpenOrdersByBranchView {
  branchId: string;
  branchName: string;
  orderCount: number;
  total: string;
}

export interface OpenOrdersAcrossBranchesView {
  orderCount: number;
  total: string;
  suppliers: OpenOrdersBySupplierView[];
  branches: OpenOrdersByBranchView[];
}

export interface OpenOrdersView {
  branchId: string;
  orderCount: number;
  total: string;
  suppliers: OpenOrdersBySupplierView[];
}

/** Money is rounded to the cent with half-up, the convention a pharmacy's books use. */
const MONEY = Prisma.Decimal.ROUND_HALF_UP;

function toMoney(value: Prisma.Decimal): Prisma.Decimal {
  return value.toDecimalPlaces(2, MONEY);
}

type OpenOrderRow = {
  supplierId: string;
  orderedAt: Date | null;
  expectedAt: Date | null;
  supplier: { name: string };
  lines: { lineTotal: Prisma.Decimal }[];
};

/**
 * Groups open orders by supplier and adds up what they commit.
 *
 * The grouping happens here rather than in the database because the money lives on the lines and the
 * supplier on the order, and a pharmacy's open orders are counted in dozens.
 */
function summariseOpenOrders(orders: OpenOrderRow[]): {
  orderCount: number;
  total: string;
  suppliers: OpenOrdersBySupplierView[];
} {
  const bySupplier = new Map<string, OpenOrdersBySupplierView>();
  let total = new Prisma.Decimal(0);

  for (const order of orders) {
    const orderTotal = order.lines.reduce(
      (sum, line) => sum.plus(line.lineTotal),
      new Prisma.Decimal(0),
    );
    total = total.plus(orderTotal);

    const existing = bySupplier.get(order.supplierId);
    if (!existing) {
      bySupplier.set(order.supplierId, {
        supplierId: order.supplierId,
        supplierName: order.supplier.name,
        orderCount: 1,
        total: toMoney(orderTotal).toFixed(2),
        oldestOrderedAt: order.orderedAt,
        earliestExpectedAt: order.expectedAt,
      });
      continue;
    }

    existing.orderCount += 1;
    existing.total = toMoney(new Prisma.Decimal(existing.total).plus(orderTotal)).toFixed(2);
    if (
      order.orderedAt !== null &&
      (existing.oldestOrderedAt === null || order.orderedAt < existing.oldestOrderedAt)
    ) {
      existing.oldestOrderedAt = order.orderedAt;
    }
    if (
      order.expectedAt !== null &&
      (existing.earliestExpectedAt === null || order.expectedAt < existing.earliestExpectedAt)
    ) {
      existing.earliestExpectedAt = order.expectedAt;
    }
  }

  const suppliers = [...bySupplier.values()].sort((left, right) => {
    const difference = new Prisma.Decimal(right.total).comparedTo(left.total);
    return difference !== 0 ? difference : left.supplierName.localeCompare(right.supplierName);
  });

  return { orderCount: orders.length, total: toMoney(total).toFixed(2), suppliers };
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

  /**
   * What this branch still has on the way: every order that has been sent and not yet fully received,
   * grouped by supplier, with the money it commits.
   *
   * A draft is not counted, because nothing has been promised yet, and a cancelled order is not
   * counted, because it is finished. The total is the sum of the stored line totals, so it is the same
   * arithmetic the order itself shows.
   *
   * The grouping happens here rather than in the database because the sum lives on the lines and the
   * supplier on the order, and a pharmacy's open orders are counted in dozens, not thousands.
   */
  async open(tenantId: string, branchId: string): Promise<OpenOrdersView> {
    return this.tenantPrisma.run(tenantId, async (tx) => {
      await this.assertBranch(tx, tenantId, branchId);

      const orders = await tx.purchaseOrder.findMany({
        where: { tenantId, branchId, status: { in: ['ORDERED', 'PARTIALLY_RECEIVED'] } },
        orderBy: { orderedAt: 'asc' },
        select: {
          id: true,
          branchId: true,
          supplierId: true,
          orderedAt: true,
          expectedAt: true,
          supplier: { select: { name: true } },
          lines: { select: { lineTotal: true } },
        },
      });

      const summary = summariseOpenOrders(orders);
      return { branchId, ...summary };
    });
  }

  /**
   * The same picture across every branch, for a buyer working for the pharmacy rather than for one
   * counter. The supplier rows are the whole pharmacy's; the branch rows say where each order is going.
   */
  async openAll(tenantId: string): Promise<OpenOrdersAcrossBranchesView> {
    return this.tenantPrisma.run(tenantId, async (tx) => {
      const orders = await tx.purchaseOrder.findMany({
        where: { tenantId, status: { in: ['ORDERED', 'PARTIALLY_RECEIVED'] } },
        orderBy: { orderedAt: 'asc' },
        select: {
          id: true,
          branchId: true,
          supplierId: true,
          orderedAt: true,
          expectedAt: true,
          supplier: { select: { name: true } },
          branch: { select: { name: true } },
          lines: { select: { lineTotal: true } },
        },
      });

      const summary = summariseOpenOrders(orders);

      const byBranch = new Map<string, OpenOrdersByBranchView>();
      for (const order of orders) {
        const orderTotal = order.lines.reduce(
          (sum, line) => sum.plus(line.lineTotal),
          new Prisma.Decimal(0),
        );
        const existing = byBranch.get(order.branchId);
        if (!existing) {
          byBranch.set(order.branchId, {
            branchId: order.branchId,
            branchName: order.branch.name,
            orderCount: 1,
            total: toMoney(orderTotal).toFixed(2),
          });
          continue;
        }
        existing.orderCount += 1;
        existing.total = toMoney(new Prisma.Decimal(existing.total).plus(orderTotal)).toFixed(2);
      }

      const branches = [...byBranch.values()].sort((left, right) => {
        const difference = new Prisma.Decimal(right.total).comparedTo(left.total);
        return difference !== 0 ? difference : left.branchName.localeCompare(right.branchName);
      });

      return { ...summary, branches };
    });
  }

  async get(tenantId: string, branchId: string, orderId: string): Promise<PurchaseOrderView> {
    return this.tenantPrisma.run(tenantId, async (tx) => {
      await this.assertBranch(tx, tenantId, branchId);
      return this.loadOrder(tx, tenantId, branchId, orderId);
    });
  }

  /**
   * Sends a draft to the supplier: it becomes an order with the day it was sent recorded.
   *
   * The status change is a conditional update, so two people pressing send at the same moment cannot
   * both succeed and send the same order twice: the database decides, and the loser is told the order
   * has already moved.
   */
  async send(
    tenantId: string,
    actorUserId: string,
    branchId: string,
    orderId: string,
  ): Promise<PurchaseOrderView> {
    return this.tenantPrisma.run(tenantId, async (tx) => {
      await this.assertBranch(tx, tenantId, branchId);
      await this.assertDraft(tx, tenantId, branchId, orderId, 'sent');

      const orderedAt = new Date();
      const moved = await tx.purchaseOrder.updateMany({
        where: { id: orderId, tenantId, branchId, status: 'DRAFT' },
        data: { status: 'ORDERED', orderedAt },
      });
      if (moved.count === 0) {
        throw new ConflictException(
          'The order changed while it was being sent; reload it and try again',
        );
      }

      await this.audit.record(
        {
          tenantId,
          actorUserId,
          branchId,
          action: 'purchase_order.sent',
          entityType: 'purchase_order',
          entityId: orderId,
          metadata: { orderedAt: orderedAt.toISOString() },
        },
        tx,
      );

      return this.loadOrder(tx, tenantId, branchId, orderId);
    });
  }

  /**
   * Cancels a draft. Nothing has been promised to the supplier yet, so the order is marked cancelled
   * and kept, never deleted.
   *
   * A sent order is not cancelled here. Once the supplier has it, the correction is a reversing
   * record rather than a change of what was sent, which is section 9's rule and a later task.
   */
  async cancel(
    tenantId: string,
    actorUserId: string,
    branchId: string,
    orderId: string,
  ): Promise<PurchaseOrderView> {
    return this.tenantPrisma.run(tenantId, async (tx) => {
      await this.assertBranch(tx, tenantId, branchId);
      await this.assertDraft(tx, tenantId, branchId, orderId, 'cancelled');

      const moved = await tx.purchaseOrder.updateMany({
        where: { id: orderId, tenantId, branchId, status: 'DRAFT' },
        data: { status: 'CANCELLED' },
      });
      if (moved.count === 0) {
        throw new ConflictException(
          'The order changed while it was being cancelled; reload it and try again',
        );
      }

      await this.audit.record(
        {
          tenantId,
          actorUserId,
          branchId,
          action: 'purchase_order.cancelled',
          entityType: 'purchase_order',
          entityId: orderId,
          metadata: { from: 'DRAFT' },
        },
        tx,
      );

      return this.loadOrder(tx, tenantId, branchId, orderId);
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

  /**
   * Rewrites the lines of a draft. The body carries the whole new set, so a line that is missing from it
   * is a line being removed.
   *
   * The database enforces the same rule the service checks: the application role may delete or update a
   * line only while its parent order is a draft, so a bug here cannot rewrite what was sent to a
   * supplier.
   */
  async replaceLines(
    tenantId: string,
    actorUserId: string,
    branchId: string,
    orderId: string,
    body: unknown,
  ): Promise<PurchaseOrderView> {
    const lines = parseReplacePurchaseOrderLines(body);

    return this.tenantPrisma.run(tenantId, async (tx) => {
      await this.assertBranch(tx, tenantId, branchId);
      await this.assertDraft(tx, tenantId, branchId, orderId, 'changed');

      const products = await tx.product.findMany({
        where: { tenantId, id: { in: lines.map((line) => line.productId) } },
        select: { id: true },
      });
      const known = new Set(products.map((product) => product.id));
      const missing = lines.find((line) => !known.has(line.productId));
      if (missing) {
        throw new NotFoundException('Product not found in this pharmacy');
      }

      const priced = lines.map((line) => {
        const quantity = new Prisma.Decimal(line.quantity);
        const unitCost = new Prisma.Decimal(line.unitCost);
        return {
          productId: line.productId,
          quantity,
          unitCost,
          lineTotal: toMoney(quantity.mul(unitCost)),
        };
      });

      await tx.purchaseOrderLine.deleteMany({ where: { tenantId, purchaseOrderId: orderId } });

      await tx.purchaseOrderLine.createMany({
        data: priced.map((line) => ({
          tenantId,
          purchaseOrderId: orderId,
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
          action: 'purchase_order.lines_changed',
          entityType: 'purchase_order',
          entityId: orderId,
          metadata: { lineCount: priced.length, total: total.toFixed(2) },
        },
        tx,
      );

      return this.loadOrder(tx, tenantId, branchId, orderId);
    });
  }

  private async loadOrder(
    tx: Prisma.TransactionClient,
    tenantId: string,
    branchId: string,
    orderId: string,
  ): Promise<PurchaseOrderView> {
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
  }

  /** Only a draft moves: a sent order is already with the supplier and a cancelled one is finished. */
  private async assertDraft(
    tx: Prisma.TransactionClient,
    tenantId: string,
    branchId: string,
    orderId: string,
    action: 'sent' | 'cancelled' | 'changed',
  ): Promise<void> {
    const order = await tx.purchaseOrder.findFirst({
      where: { id: orderId, tenantId, branchId },
      select: { status: true },
    });
    if (!order) {
      throw new NotFoundException('Purchase order not found');
    }
    if (order.status !== 'DRAFT') {
      throw new ConflictException(
        `Only a draft order can be ${action}; this one is ${order.status}`,
      );
    }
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
