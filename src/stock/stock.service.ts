import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { DISPLAY_TIME_ZONE } from '../common/date-window';
import { localDateText } from '../common/zoned-time';
import { TenantPrismaService } from '../tenant/tenant-prisma.service';
import { parseBatchesQuery } from './batches-query.dto';
import { parseMovementsQuery } from './stock-query.dto';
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

export interface StockView {
  productId: string;
  productName: string;
  unit: string;
  quantity: string;
  updatedAt: Date;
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
}
