import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { DISPLAY_TIME_ZONE } from '../common/date-window';
import { localDateText } from '../common/zoned-time';
import { TenantPrismaService } from '../tenant/tenant-prisma.service';
import { parseBatchesQuery } from './batches-query.dto';
import {
  parseLedgerQuery,
  parseLowStockQuery,
  parseMovementsQuery,
  parseReconciliationQuery,
} from './stock-query.dto';
import { parseAdjustStock, parseReceiveStock, parseTransferStock } from './stock.dto';

export interface BatchView {
  id: string;
  productId: string;
  productName: string;
  batchNumber: string;
  expiryDate: string | null;
  quantity: string;
  expired: boolean;
}

export interface StockLedgerEntryView {
  id: string;
  createdAt: Date;
  reason: string;
  quantityDelta: string;
  /** What the shelf held after this movement, inside the window. */
  quantityAfter: string;
  referenceType: string | null;
  referenceId: string | null;
}

export interface StockLedgerView {
  productId: string;
  productName: string;
  unit: string;
  from: Date | null;
  until: Date | null;
  openingQuantity: string;
  closingQuantity: string;
  /** What the shelf holds now, so the ledger can be checked against it. */
  onHand: string;
  truncated: boolean;
  entries: StockLedgerEntryView[];
}

export interface MovementView {
  id: string;
  productId: string;
  productName: string;
  batchId: string | null;
  quantityDelta: string;
  reason: string;
  referenceType: string | null;
  referenceId: string | null;
  createdAt: Date;
}

export interface LowStockView {
  productId: string;
  productName: string;
  unit: string;
  quantity: string;
  threshold: string;
  /** How much would have to arrive to reach the threshold. */
  shortfall: string;
}

export interface StockView {
  productId: string;
  productName: string;
  unit: string;
  quantity: string;
  updatedAt: Date;
}

export interface StockReconciliationRowView {
  productId: string;
  productName: string;
  unit: string;
  /** What the shelf row says. A product with batches and no shelf row reads as zero. */
  shelfQuantity: string;
  /** What the batches at this branch add up to. */
  batchQuantity: string;
  /** Shelf less batches: positive is stock the batches cannot explain, negative is a batch the shelf does not hold. */
  difference: string;
  batchCount: number;
}

export interface StockReconciliationView {
  branchId: string;
  /** How many products the branch has a shelf row or a batch for. */
  productsChecked: number;
  /** How many of them disagree, before the page is cut. */
  mismatchCount: number;
  truncated: boolean;
  rows: StockReconciliationRowView[];
}

/**
 * Moves stock. Every change writes an append-only movement row in the same transaction as the
 * quantity update, so the log and the quantity cannot disagree: either both land or neither does.
 *
 * Section 7's rule for offline work applies here in spirit and in code: stock is never allowed to
 * go negative. An operation that would take it below zero is refused rather than clamped, because
 * clamping would silently invent stock that does not exist.
 */
@Injectable()
export class StockService {
  constructor(private readonly tenantPrisma: TenantPrismaService) {}

  async list(tenantId: string, branchId: string): Promise<StockView[]> {
    return this.tenantPrisma.run(tenantId, async (tx) => {
      await this.assertBranch(tx, tenantId, branchId);

      const rows = await tx.stockItem.findMany({
        where: { tenantId, branchId },
        orderBy: { createdAt: 'asc' },
        select: {
          quantity: true,
          updatedAt: true,
          product: { select: { id: true, name: true, unit: true } },
        },
      });

      return rows.map((row) => ({
        productId: row.product.id,
        productName: row.product.name,
        unit: row.product.unit,
        quantity: row.quantity.toFixed(3),
        updatedAt: row.updatedAt,
      }));
    });
  }

  /**
   * The batches at one branch, soonest expiry first, which is the weekly shelf check.
   *
   * A batch with no expiry date sorts last: it cannot be reviewed against a date, so it belongs at the
   * end rather than in the middle of the urgent rows. `expired` is computed against today in the display
   * timezone, so a box that expires today reads as still usable until the day is over.
   */
  async batches(tenantId: string, branchId: string, query: unknown): Promise<BatchView[]> {
    const { productId, expiringBy, limit } = parseBatchesQuery(query);
    const today = localDateText(new Date(), DISPLAY_TIME_ZONE);

    return this.tenantPrisma.run(tenantId, async (tx) => {
      await this.assertBranch(tx, tenantId, branchId);

      const rows = await tx.stockBatch.findMany({
        where: {
          tenantId,
          branchId,
          ...(productId === undefined ? {} : { productId }),
          ...(expiringBy === undefined ? {} : { expiryDate: { lte: expiringBy } }),
        },
        orderBy: [{ expiryDate: { sort: 'asc', nulls: 'last' } }, { createdAt: 'asc' }],
        take: limit,
        select: {
          id: true,
          productId: true,
          batchNumber: true,
          expiryDate: true,
          quantity: true,
          product: { select: { name: true } },
        },
      });

      return rows.map((row) => {
        const expiry = row.expiryDate === null ? null : row.expiryDate.toISOString().slice(0, 10);
        return {
          id: row.id,
          productId: row.productId,
          productName: row.product.name,
          batchNumber: row.batchNumber,
          expiryDate: expiry,
          quantity: row.quantity.toFixed(3),
          expired: expiry !== null && expiry < today,
        };
      });
    });
  }

  /**
   * The append-only movement log of one branch, newest first.
   *
   * This is the record a reconciliation reads: the sum of these rows must equal the quantity on the
   * shelf, and a row can never be edited or removed, only added.
   */
  async movements(tenantId: string, branchId: string, query: unknown): Promise<MovementView[]> {
    const { from, until, limit, productId } = parseMovementsQuery(query);

    return this.tenantPrisma.run(tenantId, async (tx) => {
      await this.assertBranch(tx, tenantId, branchId);

      const createdAt: Prisma.DateTimeFilter = {};
      if (from) {
        createdAt.gte = from;
      }
      if (until) {
        createdAt.lt = until;
      }

      const rows = await tx.stockMovement.findMany({
        where: {
          tenantId,
          branchId,
          ...(productId === undefined ? {} : { productId }),
          ...(from || until ? { createdAt } : {}),
        },
        orderBy: { createdAt: 'desc' },
        take: limit,
        select: {
          id: true,
          productId: true,
          batchId: true,
          quantityDelta: true,
          reason: true,
          referenceType: true,
          referenceId: true,
          createdAt: true,
          product: { select: { name: true } },
        },
      });

      return rows.map((row) => ({
        id: row.id,
        productId: row.productId,
        productName: row.product.name,
        batchId: row.batchId,
        quantityDelta: row.quantityDelta.toFixed(3),
        reason: row.reason,
        referenceType: row.referenceType,
        referenceId: row.referenceId,
        createdAt: row.createdAt,
      }));
    });
  }

  async receive(tenantId: string, branchId: string, body: unknown): Promise<StockView> {
    const input = parseReceiveStock(body);

    return this.tenantPrisma.run(tenantId, async (tx) => {
      await this.assertBranch(tx, tenantId, branchId);
      const product = await this.assertProduct(tx, tenantId, input.productId);

      const quantity = new Prisma.Decimal(input.quantity);
      const existing = await tx.stockItem.findUnique({
        where: { branchId_productId: { branchId, productId: input.productId } },
      });

      const updated = existing
        ? await tx.stockItem.update({
            where: { id: existing.id },
            data: { quantity: existing.quantity.plus(quantity) },
          })
        : await tx.stockItem.create({
            data: { tenantId, branchId, productId: input.productId, quantity },
          });

      let batchId: string | null = null;
      if (input.batchNumber !== undefined) {
        // A box that has already expired is not received: taking it in would put it on the shelf beside usable
        // stock and only the expiry order stands between it and a customer.
        const today = localDateText(new Date(), DISPLAY_TIME_ZONE);
        if (input.expiryDate !== undefined && input.expiryDate < today) {
          throw new ConflictException(
            `Batch ${input.batchNumber} expired on ${input.expiryDate} and cannot be received`,
          );
        }

        // The same batch number at a different expiry is two batches wearing one label, so it is refused rather
        // than merged: the shelf would otherwise carry a date that only half its boxes have.
        const onShelf = await tx.stockBatch.findFirst({
          where: { tenantId, branchId, productId: input.productId, batchNumber: input.batchNumber },
          select: { id: true, expiryDate: true },
        });
        if (onShelf && input.expiryDate !== undefined) {
          const stored =
            onShelf.expiryDate === null ? null : onShelf.expiryDate.toISOString().slice(0, 10);
          if (stored !== input.expiryDate) {
            throw new ConflictException(
              `Batch ${input.batchNumber} is already on the shelf with expiry ${stored ?? 'no date'}, and this receipt says ${input.expiryDate}`,
            );
          }
        }

        const batch = await tx.stockBatch.upsert({
          where: {
            branchId_productId_batchNumber: {
              branchId,
              productId: input.productId,
              batchNumber: input.batchNumber,
            },
          },
          create: {
            tenantId,
            branchId,
            productId: input.productId,
            batchNumber: input.batchNumber,
            expiryDate: input.expiryDate === undefined ? null : new Date(input.expiryDate),
            quantity,
          },
          update: { quantity: { increment: quantity } },
        });
        batchId = batch.id;
      }

      await tx.stockMovement.create({
        data: {
          tenantId,
          branchId,
          productId: input.productId,
          batchId,
          quantityDelta: quantity,
          reason: 'RECEIPT',
          referenceType: input.referenceType ?? null,
          referenceId: input.referenceId ?? null,
        },
      });

      return {
        productId: product.id,
        productName: product.name,
        unit: product.unit,
        quantity: updated.quantity.toFixed(3),
        updatedAt: updated.updatedAt,
      };
    });
  }

  async adjust(tenantId: string, branchId: string, body: unknown): Promise<StockView> {
    const input = parseAdjustStock(body);

    return this.tenantPrisma.run(tenantId, async (tx) => {
      await this.assertBranch(tx, tenantId, branchId);
      const product = await this.assertProduct(tx, tenantId, input.productId);

      const existing = await tx.stockItem.findUnique({
        where: { branchId_productId: { branchId, productId: input.productId } },
      });
      if (!existing) {
        throw new NotFoundException('This product has no stock at this branch yet');
      }

      const delta = new Prisma.Decimal(input.quantityDelta);
      const resulting = existing.quantity.plus(delta);
      if (resulting.isNegative()) {
        throw new ConflictException(
          `Stock cannot go below zero: ${existing.quantity.toFixed(3)} on hand, ${input.quantityDelta} requested`,
        );
      }

      const updated = await tx.stockItem.update({
        where: { id: existing.id },
        data: { quantity: resulting },
      });

      await tx.stockMovement.create({
        data: {
          tenantId,
          branchId,
          productId: input.productId,
          quantityDelta: delta,
          reason: input.reason,
          referenceType: input.note === undefined ? null : 'note',
          referenceId: input.note ?? null,
        },
      });

      return {
        productId: product.id,
        productName: product.name,
        unit: product.unit,
        quantity: updated.quantity.toFixed(3),
        updatedAt: updated.updatedAt,
      };
    });
  }

  /**
   * Moves stock between two branches of the same tenant in one transaction: the source decrement,
   * the destination increment and both movements land together, so a half-transfer is impossible.
   *
   * Batches are not carried across: transferring at product level keeps the rule simple, and moving
   * a specific batch needs the caller to choose one, which belongs with the transfer screens.
   */
  async transfer(tenantId: string, fromBranchId: string, body: unknown): Promise<StockView> {
    const input = parseTransferStock(body);

    if (input.toBranchId === fromBranchId) {
      throw new ConflictException('Source and destination branch are the same');
    }

    return this.tenantPrisma.run(tenantId, async (tx) => {
      await this.assertBranch(tx, tenantId, fromBranchId);
      await this.assertBranch(tx, tenantId, input.toBranchId);
      const product = await this.assertProduct(tx, tenantId, input.productId);

      const quantity = new Prisma.Decimal(input.quantity);

      const source = await tx.stockItem.findUnique({
        where: { branchId_productId: { branchId: fromBranchId, productId: input.productId } },
      });
      if (!source) {
        throw new NotFoundException('This product has no stock at the source branch');
      }
      if (source.quantity.lessThan(quantity)) {
        throw new ConflictException(
          `Not enough stock to transfer: ${source.quantity.toFixed(3)} on hand, ${input.quantity} requested`,
        );
      }

      const updatedSource = await tx.stockItem.update({
        where: { id: source.id },
        data: { quantity: source.quantity.minus(quantity) },
      });

      const destination = await tx.stockItem.findUnique({
        where: { branchId_productId: { branchId: input.toBranchId, productId: input.productId } },
      });
      if (destination) {
        await tx.stockItem.update({
          where: { id: destination.id },
          data: { quantity: destination.quantity.plus(quantity) },
        });
      } else {
        await tx.stockItem.create({
          data: {
            tenantId,
            branchId: input.toBranchId,
            productId: input.productId,
            quantity,
          },
        });
      }

      await tx.stockMovement.create({
        data: {
          tenantId,
          branchId: fromBranchId,
          productId: input.productId,
          quantityDelta: quantity.negated(),
          reason: 'TRANSFER_OUT',
          referenceType: 'branch_transfer',
          referenceId: input.toBranchId,
        },
      });

      await tx.stockMovement.create({
        data: {
          tenantId,
          branchId: input.toBranchId,
          productId: input.productId,
          quantityDelta: quantity,
          reason: 'TRANSFER_IN',
          referenceType: 'branch_transfer',
          referenceId: fromBranchId,
        },
      });

      return {
        productId: product.id,
        productName: product.name,
        unit: product.unit,
        quantity: updatedSource.quantity.toFixed(3),
        updatedAt: updatedSource.updatedAt,
      };
    });
  }

  /**
   * Where the shelf and its batches disagree, at one branch.
   *
   * A shelf row is the total and its batch rows are the boxes the total is made of, so the two should add up. Receipts
   * write both and a count corrects one of them, so a disagreement means something wrote one side without the other.
   * This reading is how that becomes visible to a pharmacist, before it reaches a counter as the refusal a batch count
   * now gives. A product held without a batch number shows here too, as shelf stock the batches cannot explain.
   */
  async reconciliation(
    tenantId: string,
    branchId: string,
    query: unknown,
  ): Promise<StockReconciliationView> {
    const { limit } = parseReconciliationQuery(query);

    return this.tenantPrisma.run(tenantId, async (tx) => {
      await this.assertBranch(tx, tenantId, branchId);

      const items = await tx.stockItem.findMany({
        where: { tenantId, branchId },
        select: {
          quantity: true,
          product: { select: { id: true, name: true, unit: true } },
        },
      });

      const batchTotals = await tx.stockBatch.groupBy({
        by: ['productId'],
        where: { tenantId, branchId },
        _sum: { quantity: true },
        _count: { _all: true },
      });

      const itemByProduct = new Map(items.map((item) => [item.product.id, item]));
      const batchByProduct = new Map(batchTotals.map((total) => [total.productId, total]));

      // A product can have batches and no shelf row, which is already a disagreement: it is read as a shelf of zero
      // rather than left out, because leaving it out would hide stock the batches say is there.
      const batchOnly = batchTotals
        .map((total) => total.productId)
        .filter((productId) => !itemByProduct.has(productId));
      const batchProducts = batchOnly.length
        ? await tx.product.findMany({
            where: { tenantId, id: { in: batchOnly } },
            select: { id: true, name: true, unit: true },
          })
        : [];

      const productById = new Map(
        [...items.map((item) => item.product), ...batchProducts].map((product) => [
          product.id,
          product,
        ]),
      );

      const rows: StockReconciliationRowView[] = [];
      for (const [productId, product] of productById) {
        const shelf = itemByProduct.get(productId)?.quantity ?? new Prisma.Decimal(0);
        const batches = batchByProduct.get(productId);
        const batchQuantity = batches?._sum.quantity ?? new Prisma.Decimal(0);
        const difference = shelf.minus(batchQuantity);
        if (difference.isZero()) {
          continue;
        }
        rows.push({
          productId,
          productName: product.name,
          unit: product.unit,
          shelfQuantity: shelf.toFixed(3),
          batchQuantity: batchQuantity.toFixed(3),
          difference: difference.toFixed(3),
          batchCount: batches?._count._all ?? 0,
        });
      }

      // The biggest disagreement first, then by name, so the same shelf reads in the same order every time.
      rows.sort((left, right) => {
        const bySize = new Prisma.Decimal(right.difference)
          .absoluteValue()
          .comparedTo(new Prisma.Decimal(left.difference).absoluteValue());
        return bySize !== 0 ? bySize : left.productName.localeCompare(right.productName);
      });

      return {
        branchId,
        productsChecked: productById.size,
        mismatchCount: rows.length,
        truncated: rows.length > limit,
        rows: rows.slice(0, limit),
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

  private async assertProduct(
    tx: Prisma.TransactionClient,
    tenantId: string,
    productId: string,
  ): Promise<{ id: string; name: string; unit: string }> {
    const product = await tx.product.findFirst({
      where: { id: productId, tenantId },
      select: { id: true, name: true, unit: true },
    });
    if (!product) {
      throw new NotFoundException('Product not found');
    }
    return product;
  }

  /**
   * One product's ledger at one branch: every movement in date order with the quantity after it, and what the shelf
   * held when the window opened and when it closed.
   *
   * The movement list answers "what happened"; this answers "why does the shelf hold this much", which is the
   * question asked when a count does not match. The opening figure is the sum of everything before the window, so a
   * short window still balances, and the closing figure is computed from the sums rather than from the page, so a
   * long ledger stays right even when the entries are truncated.
   */
  async ledger(tenantId: string, branchId: string, query: unknown): Promise<StockLedgerView> {
    const { from, until, limit, productId } = parseLedgerQuery(query);

    return this.tenantPrisma.run(tenantId, async (tx) => {
      await this.assertBranch(tx, tenantId, branchId);
      const product = await this.assertProduct(tx, tenantId, productId);

      // With no window there is nothing before it, so the ledger starts at zero rather than at the sum of the
      // movements it is about to list.
      let openingQuantity = new Prisma.Decimal(0);
      if (from) {
        const opening = await tx.stockMovement.aggregate({
          where: { tenantId, branchId, productId, createdAt: { lt: from } },
          _sum: { quantityDelta: true },
        });
        openingQuantity = opening._sum.quantityDelta ?? new Prisma.Decimal(0);
      }

      const createdAt: Prisma.DateTimeFilter = {};
      if (from) {
        createdAt.gte = from;
      }
      if (until) {
        createdAt.lt = until;
      }

      const windowed = await tx.stockMovement.aggregate({
        where: {
          tenantId,
          branchId,
          productId,
          ...(from || until ? { createdAt } : {}),
        },
        _sum: { quantityDelta: true },
      });
      const closingQuantity = openingQuantity.plus(
        windowed._sum.quantityDelta ?? new Prisma.Decimal(0),
      );

      const rows = await tx.stockMovement.findMany({
        where: {
          tenantId,
          branchId,
          productId,
          ...(from || until ? { createdAt } : {}),
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: limit + 1,
        select: {
          id: true,
          quantityDelta: true,
          reason: true,
          referenceType: true,
          referenceId: true,
          createdAt: true,
        },
      });
      const truncated = rows.length > limit;
      const page = truncated ? rows.slice(0, limit) : rows;

      const onHand = await tx.stockItem.findUnique({
        where: { branchId_productId: { branchId, productId } },
        select: { quantity: true },
      });

      let running = openingQuantity;
      const entries = page.map((row) => {
        running = running.plus(row.quantityDelta);
        return {
          id: row.id,
          createdAt: row.createdAt,
          reason: row.reason,
          quantityDelta: row.quantityDelta.toFixed(3),
          quantityAfter: running.toFixed(3),
          referenceType: row.referenceType,
          referenceId: row.referenceId,
        };
      });

      return {
        productId: product.id,
        productName: product.name,
        unit: product.unit,
        from: from ?? null,
        until: until ?? null,
        openingQuantity: openingQuantity.toFixed(3),
        closingQuantity: closingQuantity.toFixed(3),
        onHand: (onHand?.quantity ?? new Prisma.Decimal(0)).toFixed(3),
        truncated,
        entries,
      };
    });
  }

  /**
   * What is running low at a branch: the products whose shelf is at or below a threshold the caller names.
   *
   * The threshold is a query parameter rather than a column, because a reorder level per product is a business rule
   * the owner has not set. A product with no stock row at this branch is not listed: it has never been stocked here,
   * which is a different fact from running out, and the branch's stock list is where that shows.
   */
  async lowStock(tenantId: string, branchId: string, query: unknown): Promise<LowStockView[]> {
    const { threshold, limit } = parseLowStockQuery(query);
    const ceiling = new Prisma.Decimal(threshold);

    return this.tenantPrisma.run(tenantId, async (tx) => {
      await this.assertBranch(tx, tenantId, branchId);

      const rows = await tx.stockItem.findMany({
        where: { tenantId, branchId, quantity: { lte: ceiling } },
        orderBy: [{ quantity: 'asc' }, { product: { name: 'asc' } }],
        take: limit,
        select: {
          productId: true,
          quantity: true,
          product: { select: { name: true, unit: true } },
        },
      });

      return rows.map((row) => ({
        productId: row.productId,
        productName: row.product.name,
        unit: row.product.unit,
        quantity: row.quantity.toFixed(3),
        threshold: ceiling.toFixed(3),
        shortfall: Prisma.Decimal.max(ceiling.minus(row.quantity), new Prisma.Decimal(0)).toFixed(
          3,
        ),
      }));
    });
  }
}
