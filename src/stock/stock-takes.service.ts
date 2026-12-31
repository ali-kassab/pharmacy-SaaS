import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { DISPLAY_TIME_ZONE } from '../common/date-window';
import { localDateText } from '../common/zoned-time';
import { TenantPrismaService } from '../tenant/tenant-prisma.service';
import { parseCreateStockTake } from './stock-takes.dto';

export interface StockTakeLineView {
  productId: string;
  productName: string;
  /** The batch counted, when the line counted one rather than the product's whole shelf. */
  batchId: string | null;
  batchNumber: string | null;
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

        // A line that names a batch counts that batch: the books said what the batch held, not what the shelf held, and
        // the shelf total moves by the difference so the two stay in step.
        let batchNumber: string | null = null;
        let systemQuantity: Prisma.Decimal;
        if (line.batchId === undefined) {
          systemQuantity = item ? item.quantity : new Prisma.Decimal(0);
        } else {
          const batch = await tx.stockBatch.findFirst({
            where: { id: line.batchId, tenantId, branchId, productId: line.productId },
            select: { id: true, batchNumber: true, quantity: true },
          });
          if (!batch) {
            throw new NotFoundException(
              `Batch ${line.batchId} is not a batch of ${product.name} at this branch`,
            );
          }
          batchNumber = batch.batchNumber;
          systemQuantity = batch.quantity;
        }

        const countedQuantity = new Prisma.Decimal(line.countedQuantity);
        const difference = countedQuantity.minus(systemQuantity);

        await tx.stockTakeLine.create({
          data: {
            tenantId,
            stockTakeId: take.id,
            productId: line.productId,
            batchId: line.batchId ?? null,
            systemQuantity,
            countedQuantity,
            difference,
          },
        });

        if (!difference.isZero()) {
          if (line.batchId === undefined) {
            // The whole shelf was counted, so the shelf is set to what was counted.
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
          } else {
            // One batch was counted: the batch is set to what was counted and the shelf total moves by the difference.
            // The shelf can never end below zero: a batch whose books hold more than the shelf does would otherwise
            // write a shelf that cannot exist, so the count is refused and names both numbers instead.
            const shelf = item ? item.quantity : new Prisma.Decimal(0);
            const shelfAfter = shelf.plus(difference);
            if (shelfAfter.isNegative()) {
              throw new ConflictException(
                `Counting batch ${batchNumber} at ${countedQuantity.toFixed(3)} would leave the shelf at ${shelfAfter.toFixed(3)}: the batch holds ${systemQuantity.toFixed(3)} and the shelf holds ${shelf.toFixed(3)}`,
              );
            }

            await tx.stockBatch.updateMany({
              where: { id: line.batchId, tenantId, branchId },
              data: { quantity: countedQuantity },
            });
            await tx.stockItem.upsert({
              where: { branchId_productId: { branchId, productId: line.productId } },
              create: {
                tenantId,
                branchId,
                productId: line.productId,
                quantity: countedQuantity,
              },
              update: { quantity: { increment: difference } },
            });
          }

          await tx.stockMovement.create({
            data: {
              tenantId,
              branchId,
              productId: line.productId,
              batchId: line.batchId ?? null,
              quantityDelta: difference,
              reason: 'ADJUSTMENT',
              referenceType: 'stock_take',
              referenceId: take.id,
              createdBy: actorUserId,
            },
          });
        }

        lines.push({
          productId: line.productId,
          productName: product.name,
          batchId: line.batchId ?? null,
          batchNumber,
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
              batchId: true,
              systemQuantity: true,
              countedQuantity: true,
              difference: true,
              product: { select: { name: true } },
              batch: { select: { batchNumber: true } },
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
        batchId: line.batchId,
        batchNumber: line.batch?.batchNumber ?? null,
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
