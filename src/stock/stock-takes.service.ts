import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { DISPLAY_TIME_ZONE } from '../common/date-window';
import { localDateText } from '../common/zoned-time';
import { TenantPrismaService } from '../tenant/tenant-prisma.service';
import { parseCreateStockTake } from './stock-takes.dto';

export interface StockTakeLineView {
  productId: string;
  productName: string;
  systemQuantity: string;
  countedQuantity: string;
  /** Counted less system: negative is stock the books had and the shelf did not. */
  difference: string;
}

export interface StockTakeView {
  id: string;
  branchId: string;
  day: string;
  note: string | null;
  createdAt: Date;
  lineCount: number;
  /** How many lines found a difference, and what they add up to: the part of the count that changed the books. */
  differenceCount: number;
  netDifference: string;
  lines: StockTakeLineView[];
}

/**
 * Counting the shelf.
 *
 * A stocktake is the record of what a person counted against what the books said, and the difference is applied to the
 * shelf as a movement for each product. Nothing is edited: the count is a record, and a count that was wrong is
 * corrected by counting again.
 */
@Injectable()
export class StockTakesService {
  constructor(private readonly tenantPrisma: TenantPrismaService) {}

  async create(
    tenantId: string,
    actorUserId: string,
    branchId: string,
    body: unknown,
  ): Promise<StockTakeView> {
    const input = parseCreateStockTake(body);
    const day = input.day ?? localDateText(new Date(), DISPLAY_TIME_ZONE);

    return this.tenantPrisma.run(tenantId, async (tx) => {
      const branch = await tx.branch.findFirst({
        where: { id: branchId, tenantId },
        select: { id: true },
      });
      if (!branch) {
        throw new NotFoundException('Branch not found');
      }

      const productIds = input.lines.map((line) => line.productId);
      const products = await tx.product.findMany({
        where: { tenantId, id: { in: productIds } },
        select: { id: true, name: true },
      });
      const byId = new Map(products.map((product) => [product.id, product]));
      for (const line of input.lines) {
        if (!byId.has(line.productId)) {
          throw new NotFoundException(`Product ${line.productId} is not in this pharmacy`);
        }
      }

      const take = await tx.stockTake.create({
        data: {
          tenantId,
          branchId,
          day: new Date(`${day}T00:00:00.000Z`),
          note: input.note ?? null,
          createdBy: actorUserId,
        },
        select: { id: true, createdAt: true },
      });

      const lines: StockTakeLineView[] = [];
      for (const line of input.lines) {
        const product = byId.get(line.productId)!;
        const item = await tx.stockItem.findUnique({
          where: { branchId_productId: { branchId, productId: line.productId } },
          select: { id: true, quantity: true },
        });
        const systemQuantity = item ? item.quantity : new Prisma.Decimal(0);
        const countedQuantity = new Prisma.Decimal(line.countedQuantity);
        const difference = countedQuantity.minus(systemQuantity);

        await tx.stockTakeLine.create({
          data: {
            tenantId,
            stockTakeId: take.id,
            productId: line.productId,
            systemQuantity,
            countedQuantity,
            difference,
          },
        });

        if (difference.isZero()) {
          lines.push({
            productId: line.productId,
            productName: product.name,
            systemQuantity: systemQuantity.toFixed(3),
            countedQuantity: countedQuantity.toFixed(3),
            difference: '0.000',
          });
          continue;
        }

        // The shelf is set to what was counted, and the movement records why it moved.
        await tx.stockItem.upsert({
          where: { branchId_productId: { branchId, productId: line.productId } },
          create: {
            tenantId,
            branchId,
            productId: line.productId,
            quantity: countedQuantity,
          },
          update: { quantity: countedQuantity },
        });
        await tx.stockMovement.create({
          data: {
            tenantId,
            branchId,
            productId: line.productId,
            quantityDelta: difference,
            reason: 'ADJUSTMENT',
            referenceType: 'stock_take',
            referenceId: take.id,
            createdBy: actorUserId,
          },
        });

        lines.push({
          productId: line.productId,
          productName: product.name,
          systemQuantity: systemQuantity.toFixed(3),
          countedQuantity: countedQuantity.toFixed(3),
          difference: difference.toFixed(3),
        });
      }

      return {
        id: take.id,
        branchId,
        day,
        note: input.note ?? null,
        createdAt: take.createdAt,
        lineCount: lines.length,
        differenceCount: lines.filter((line) => line.difference !== '0.000').length,
        netDifference: lines
          .reduce(
            (sum, line) => sum.plus(new Prisma.Decimal(line.difference)),
            new Prisma.Decimal(0),
          )
          .toFixed(3),
        lines,
      };
    });
  }

  async get(tenantId: string, branchId: string, stockTakeId: string): Promise<StockTakeView> {
    return this.tenantPrisma.run(tenantId, async (tx) => {
      const branch = await tx.branch.findFirst({
        where: { id: branchId, tenantId },
        select: { id: true },
      });
      if (!branch) {
        throw new NotFoundException('Branch not found');
      }

      const take = await tx.stockTake.findFirst({
        where: { id: stockTakeId, tenantId, branchId },
        select: {
          id: true,
          branchId: true,
          day: true,
          note: true,
          createdAt: true,
          lines: {
            select: {
              productId: true,
              systemQuantity: true,
              countedQuantity: true,
              difference: true,
              product: { select: { name: true } },
            },
          },
        },
      });
      if (!take) {
        throw new NotFoundException('Stocktake not found');
      }

      const lines: StockTakeLineView[] = take.lines.map((line) => ({
        productId: line.productId,
        productName: line.product.name,
        systemQuantity: line.systemQuantity.toFixed(3),
        countedQuantity: line.countedQuantity.toFixed(3),
        difference: line.difference.toFixed(3),
      }));

      return {
        id: take.id,
        branchId: take.branchId,
        day: take.day.toISOString().slice(0, 10),
        note: take.note,
        createdAt: take.createdAt,
        lineCount: lines.length,
        differenceCount: lines.filter((line) => line.difference !== '0.000').length,
        netDifference: lines
          .reduce(
            (sum, line) => sum.plus(new Prisma.Decimal(line.difference)),
            new Prisma.Decimal(0),
          )
          .toFixed(3),
        lines,
      };
    });
  }
}
