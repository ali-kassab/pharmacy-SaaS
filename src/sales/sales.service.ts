import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { TenantPrismaService } from '../tenant/tenant-prisma.service';
import { parseCreateSale } from './sales.dto';

export interface SaleLineView {
  productId: string;
  productName: string;
  quantity: string;
  unitPrice: string;
  discount: string;
  lineTotal: string;
}

export interface SaleView {
  id: string;
  branchId: string;
  status: string;
  subtotal: string;
  discountTotal: string;
  total: string;
  createdAt: Date;
  lines: SaleLineView[];
}

/** Money is rounded to the cent with half-up, the convention a pharmacy's books use. */
const MONEY = Prisma.Decimal.ROUND_HALF_UP;

function toMoney(value: Prisma.Decimal): Prisma.Decimal {
  return value.toDecimalPlaces(2, MONEY);
}

/**
 * Records a sale: prices it from the product record, takes the stock it sold, and writes one
 * movement per line. Everything happens in the tenant transaction, so a sale that fails on its
 * last line leaves no stock taken and no sale recorded.
 *
 * The stock decrement is an atomic conditional update rather than read-then-write. Under two
 * simultaneous sales of the last box, the database decides: the second update matches no row and
 * this service refuses the sale, where a read followed by a write would have let both pass the
 * check and left the shelf at minus one.
 */
@Injectable()
export class SalesService {
  constructor(
    private readonly tenantPrisma: TenantPrismaService,
    private readonly audit: AuditService,
  ) {}

  async create(
    tenantId: string,
    actorUserId: string,
    branchId: string,
    body: unknown,
  ): Promise<SaleView> {
    const input = parseCreateSale(body);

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
        select: { id: true, name: true, sellPrice: true, isActive: true },
      });
      const byId = new Map(products.map((product) => [product.id, product]));

      const priced = input.lines.map((line) => {
        const product = byId.get(line.productId);
        if (!product) {
          throw new NotFoundException('Product not found in this pharmacy');
        }
        if (!product.isActive) {
          throw new ConflictException(`Product is no longer sold: ${product.name}`);
        }

        const quantity = new Prisma.Decimal(line.quantity);
        const unitPrice = product.sellPrice;
        const gross = toMoney(quantity.mul(unitPrice));
        const discount = toMoney(new Prisma.Decimal(line.discount ?? '0'));
        if (discount.greaterThan(gross)) {
          throw new ConflictException(
            `Discount on ${product.name} is larger than the line value of ${gross.toFixed(2)}`,
          );
        }

        return {
          productId: product.id,
          productName: product.name,
          quantity,
          unitPrice,
          discount,
          gross,
          lineTotal: toMoney(gross.minus(discount)),
        };
      });

      const subtotal = toMoney(
        priced.reduce((sum, line) => sum.plus(line.gross), new Prisma.Decimal(0)),
      );
      const discountTotal = toMoney(
        priced.reduce((sum, line) => sum.plus(line.discount), new Prisma.Decimal(0)),
      );
      const total = toMoney(subtotal.minus(discountTotal));

      const sale = await tx.sale.create({
        data: {
          tenantId,
          branchId,
          subtotal,
          discountTotal,
          total,
          createdBy: actorUserId,
        },
        select: { id: true, status: true, createdAt: true },
      });

      await tx.saleLine.createMany({
        data: priced.map((line) => ({
          tenantId,
          saleId: sale.id,
          productId: line.productId,
          quantity: line.quantity,
          unitPrice: line.unitPrice,
          discount: line.discount,
          lineTotal: line.lineTotal,
        })),
      });

      // One lock order for every sale, so two carts holding the same products cannot deadlock
      // each other by taking the rows in opposite order.
      const byProduct = [...priced].sort((left, right) =>
        left.productId < right.productId ? -1 : left.productId > right.productId ? 1 : 0,
      );

      for (const line of byProduct) {
        const taken = await tx.stockItem.updateMany({
          where: {
            tenantId,
            branchId,
            productId: line.productId,
            quantity: { gte: line.quantity },
          },
          data: { quantity: { decrement: line.quantity } },
        });

        if (taken.count === 0) {
          const onHand = await tx.stockItem.findUnique({
            where: { branchId_productId: { branchId, productId: line.productId } },
            select: { quantity: true },
          });
          if (!onHand) {
            throw new ConflictException(`No stock of ${line.productName} at this branch`);
          }
          throw new ConflictException(
            `Not enough stock of ${line.productName}: ${onHand.quantity.toFixed(3)} on hand, ${line.quantity.toFixed(3)} requested`,
          );
        }

        await tx.stockMovement.create({
          data: {
            tenantId,
            branchId,
            productId: line.productId,
            quantityDelta: line.quantity.negated(),
            reason: 'SALE',
            referenceType: 'sale',
            referenceId: sale.id,
          },
        });
      }

      await this.audit.record(
        {
          tenantId,
          actorUserId,
          branchId,
          action: 'sale.created',
          entityType: 'sale',
          entityId: sale.id,
          metadata: {
            total: total.toFixed(2),
            lineCount: priced.length,
            note: input.note ?? null,
          },
        },
        tx,
      );

      return {
        id: sale.id,
        branchId,
        status: sale.status,
        subtotal: subtotal.toFixed(2),
        discountTotal: discountTotal.toFixed(2),
        total: total.toFixed(2),
        createdAt: sale.createdAt,
        lines: priced.map((line) => ({
          productId: line.productId,
          productName: line.productName,
          quantity: line.quantity.toFixed(3),
          unitPrice: line.unitPrice.toFixed(4),
          discount: line.discount.toFixed(2),
          lineTotal: line.lineTotal.toFixed(2),
        })),
      };
    });
  }
}
