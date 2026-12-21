import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { TenantPrismaService } from '../tenant/tenant-prisma.service';
import { parseAdjustStock, parseReceiveStock } from './stock.dto';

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
