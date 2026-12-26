import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { addDays, localDateText, startOfDay, startOfNextDay } from '../common/zoned-time';
import { TenantPrismaService } from '../tenant/tenant-prisma.service';
import { DISPLAY_TIME_ZONE, parseListSalesQuery, parseSalesWindow } from './sales-query.dto';
import { parseCreateSale } from './sales.dto';

export interface SaleLineView {
  productId: string;
  productName: string;
  quantity: string;
  unitPrice: string;
  discount: string;
  lineTotal: string;
}

export interface ProductSalesView {
  productId: string;
  productName: string;
  quantitySold: string;
  gross: string;
  discounts: string;
  net: string;
  lineCount: number;
}

export interface DailySalesView {
  day: string;
  count: number;
  gross: string;
  discounts: string;
  net: string;
}

export interface SalesSummaryView {
  count: number;
  gross: string;
  discounts: string;
  net: string;
  from: Date | null;
  until: Date | null;
}

export interface VoidedSaleView {
  id: string;
  total: string;
  createdAt: Date;
  lineCount: number;
  /** When it was voided, from the audit record rather than from the sale's updated timestamp. */
  voidedAt: Date | null;
  voidedById: string | null;
  voidedByName: string | null;
}

export interface SaleSummaryView {
  id: string;
  branchId: string;
  status: string;
  subtotal: string;
  discountTotal: string;
  total: string;
  createdAt: Date;
  lineCount: number;
}

export interface CustomerHistoryProductView {
  productId: string;
  productName: string;
  quantity: string;
  amount: string;
}

export interface CustomerHistoryView {
  customerId: string;
  customerName: string;
  from: Date | null;
  until: Date | null;
  saleCount: number;
  total: string;
  lastPurchaseAt: Date | null;
  products: CustomerHistoryProductView[];
}

export interface CustomerSaleView {
  id: string;
  branchId: string;
  branchName: string;
  status: string;
  subtotal: string;
  discountTotal: string;
  total: string;
  createdAt: Date;
  lineCount: number;
}

export interface SaleView {
  id: string;
  branchId: string;
  customerId: string | null;
  customerName: string | null;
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

  /**
   * Sales of one branch, newest first, with an optional window.
   *
   * The window is read by parseListSalesQuery, which turns a plain date into the whole Cairo day,
   * because a till's "today" is a local day and the database stores UTC.
   */
  async list(tenantId: string, branchId: string, query: unknown): Promise<SaleSummaryView[]> {
    const { from, until, limit } = parseListSalesQuery(query);

    return this.tenantPrisma.run(tenantId, async (tx) => {
      await this.assertBranch(tx, tenantId, branchId);

      const createdAt: Prisma.DateTimeFilter = {};
      if (from) {
        createdAt.gte = from;
      }
      if (until) {
        createdAt.lt = until;
      }

      const rows = await tx.sale.findMany({
        where: { tenantId, branchId, ...(from || until ? { createdAt } : {}) },
        orderBy: { createdAt: 'desc' },
        take: limit,
        select: {
          id: true,
          branchId: true,
          status: true,
          subtotal: true,
          discountTotal: true,
          total: true,
          createdAt: true,
          _count: { select: { lines: true } },
        },
      });

      return rows.map((row) => ({
        id: row.id,
        branchId: row.branchId,
        status: row.status,
        subtotal: row.subtotal.toFixed(2),
        discountTotal: row.discountTotal.toFixed(2),
        total: row.total.toFixed(2),
        createdAt: row.createdAt,
        lineCount: row._count.lines,
      }));
    });
  }

  /**
   * The money a branch took in a window: how many sales, what they came to before discounts, what was
   * discounted, and the net.
   *
   * Voided sales are left out. A voided sale is a correction, not revenue, and counting it would make
   * the figure disagree with the money in the drawer.
   */
  async summary(tenantId: string, branchId: string, query: unknown): Promise<SalesSummaryView> {
    const { from, until } = parseSalesWindow(query);

    return this.tenantPrisma.run(tenantId, async (tx) => {
      await this.assertBranch(tx, tenantId, branchId);

      const createdAt: Prisma.DateTimeFilter = {};
      if (from) {
        createdAt.gte = from;
      }
      if (until) {
        createdAt.lt = until;
      }

      const totals = await tx.sale.aggregate({
        where: {
          tenantId,
          branchId,
          status: 'COMPLETED',
          ...(from || until ? { createdAt } : {}),
        },
        _count: { _all: true },
        _sum: { subtotal: true, discountTotal: true, total: true },
      });

      const zero = new Prisma.Decimal(0);
      return {
        count: totals._count._all,
        gross: (totals._sum.subtotal ?? zero).toFixed(2),
        discounts: (totals._sum.discountTotal ?? zero).toFixed(2),
        net: (totals._sum.total ?? zero).toFixed(2),
        from: from ?? null,
        until: until ?? null,
      };
    });
  }

  /**
   * What each product sold in a window, which is what the reports section calls product movement.
   *
   * The gross of a line is its net plus its discount, because a line stores exactly those two, so the
   * figure stays in the database's own arithmetic rather than being recomputed here from a quantity
   * and a price that may have changed since.
   */
  async byProduct(tenantId: string, branchId: string, query: unknown): Promise<ProductSalesView[]> {
    const { from, until, limit } = parseListSalesQuery(query);

    return this.tenantPrisma.run(tenantId, async (tx) => {
      await this.assertBranch(tx, tenantId, branchId);

      const createdAt: Prisma.DateTimeFilter = {};
      if (from) {
        createdAt.gte = from;
      }
      if (until) {
        createdAt.lt = until;
      }

      const grouped = await tx.saleLine.groupBy({
        by: ['productId'],
        where: {
          tenantId,
          sale: {
            branchId,
            status: 'COMPLETED',
            ...(from || until ? { createdAt } : {}),
          },
        },
        _sum: { quantity: true, discount: true, lineTotal: true },
        _count: { _all: true },
        orderBy: { _sum: { lineTotal: 'desc' } },
        take: limit,
      });

      if (grouped.length === 0) {
        return [];
      }

      const products = await tx.product.findMany({
        where: { tenantId, id: { in: grouped.map((row) => row.productId) } },
        select: { id: true, name: true },
      });
      const names = new Map(products.map((product) => [product.id, product.name]));
      const zero = new Prisma.Decimal(0);

      return grouped.map((row) => {
        const net = row._sum.lineTotal ?? zero;
        const discounts = row._sum.discount ?? zero;
        return {
          productId: row.productId,
          productName: names.get(row.productId) ?? '',
          quantitySold: (row._sum.quantity ?? zero).toFixed(3),
          gross: net.plus(discounts).toFixed(2),
          discounts: discounts.toFixed(2),
          net: net.toFixed(2),
          lineCount: row._count._all,
        };
      });
    });
  }

  /**
   * One row per Cairo day: how many sales and what they came to.
   *
   * The grouping happens in the database with `AT TIME ZONE`, so a sale at 00:30 Cairo time lands on
   * its own day rather than the UTC day before, and the arithmetic stays in numeric.
   *
   * With no window given, the report covers the last thirty Cairo days ending today. A report with no
   * bound would otherwise scan every sale the pharmacy ever made, and a month is what a manager reads.
   * Days with no sales are left out rather than filled with zeros.
   */
  async byDay(tenantId: string, branchId: string, query: unknown): Promise<DailySalesView[]> {
    const parsed = parseSalesWindow(query);
    const today = localDateText(new Date(), DISPLAY_TIME_ZONE);
    const from = parsed.from ?? startOfDay(addDays(today, -29), DISPLAY_TIME_ZONE);
    const until = parsed.until ?? startOfNextDay(today, DISPLAY_TIME_ZONE);

    return this.tenantPrisma.run(tenantId, async (tx) => {
      await this.assertBranch(tx, tenantId, branchId);

      const rows = await tx.$queryRaw<
        { day: string; count: number; gross: string; discounts: string; net: string }[]
      >`
        SELECT to_char((created_at AT TIME ZONE ${DISPLAY_TIME_ZONE})::date, 'YYYY-MM-DD') AS day,
               count(*)::int AS count,
               coalesce(sum(subtotal), 0)::text AS gross,
               coalesce(sum(discount_total), 0)::text AS discounts,
               coalesce(sum(total), 0)::text AS net
        FROM sale
        WHERE tenant_id = ${tenantId}::uuid
          AND branch_id = ${branchId}::uuid
          AND status = 'COMPLETED'
          AND created_at >= ${from}
          AND created_at < ${until}
        GROUP BY 1
        ORDER BY 1 DESC
      `;

      return rows.map((row) => ({
        day: row.day,
        count: Number(row.count),
        gross: new Prisma.Decimal(row.gross).toFixed(2),
        discounts: new Prisma.Decimal(row.discounts).toFixed(2),
        net: new Prisma.Decimal(row.net).toFixed(2),
      }));
    });
  }

  /**
   * What one customer bought, newest first, with the branch each sale happened at.
   *
   * The customer is checked first, so a customer from another pharmacy reads as a plain not-found
   * rather than an empty list that would confirm the id exists somewhere.
   */
  async byCustomer(
    tenantId: string,
    customerId: string,
    query: unknown,
  ): Promise<CustomerSaleView[]> {
    const { from, until, limit } = parseListSalesQuery(query);

    return this.tenantPrisma.run(tenantId, async (tx) => {
      const customer = await tx.customer.findFirst({
        where: { id: customerId, tenantId },
        select: { id: true },
      });
      if (!customer) {
        throw new NotFoundException('Customer not found');
      }

      const createdAt: Prisma.DateTimeFilter = {};
      if (from) {
        createdAt.gte = from;
      }
      if (until) {
        createdAt.lt = until;
      }

      const rows = await tx.sale.findMany({
        where: {
          tenantId,
          customerId,
          status: 'COMPLETED',
          ...(from || until ? { createdAt } : {}),
        },
        orderBy: { createdAt: 'desc' },
        take: limit,
        select: {
          id: true,
          branchId: true,
          status: true,
          subtotal: true,
          discountTotal: true,
          total: true,
          createdAt: true,
          branch: { select: { name: true } },
          _count: { select: { lines: true } },
        },
      });

      return rows.map((row) => ({
        id: row.id,
        branchId: row.branchId,
        branchName: row.branch.name,
        status: row.status,
        subtotal: row.subtotal.toFixed(2),
        discountTotal: row.discountTotal.toFixed(2),
        total: row.total.toFixed(2),
        createdAt: row.createdAt,
        lineCount: row._count.lines,
      }));
    });
  }

  /** One sale with its lines, for a reprint or a return to read. */
  async get(tenantId: string, branchId: string, saleId: string): Promise<SaleView> {
    return this.tenantPrisma.run(tenantId, async (tx) => {
      await this.assertBranch(tx, tenantId, branchId);
      return this.loadSale(tx, tenantId, branchId, saleId);
    });
  }

  /**
   * Void a completed sale: the mistake a counter makes, corrected by a record rather than by an edit.
   *
   * The status moves to VOIDED in a conditional update, so two voids sent at once cannot both win and put the stock
   * back twice. The stock returns to the shelf with a movement for each line, carrying the reason RETURN and naming
   * the void, so the shelf has a record of why it went up. The sale itself is not deleted and its lines are not
   * touched: the money it took stays in the record and every reading already leaves a voided sale out of revenue.
   */
  async void(
    tenantId: string,
    actorUserId: string,
    branchId: string,
    saleId: string,
  ): Promise<SaleView> {
    return this.tenantPrisma.run(tenantId, async (tx) => {
      await this.assertBranch(tx, tenantId, branchId);

      const sale = await tx.sale.findFirst({
        where: { id: saleId, tenantId, branchId },
        select: {
          id: true,
          status: true,
          total: true,
          lines: { select: { productId: true, quantity: true } },
        },
      });
      if (!sale) {
        throw new NotFoundException('Sale not found');
      }
      if (sale.status === 'VOIDED') {
        throw new ConflictException('This sale is already voided');
      }

      const voided = await tx.sale.updateMany({
        where: { id: saleId, tenantId, branchId, status: 'COMPLETED' },
        data: { status: 'VOIDED' },
      });
      if (voided.count === 0) {
        throw new ConflictException('This sale is already voided');
      }

      for (const line of sale.lines) {
        await tx.stockItem.upsert({
          where: { branchId_productId: { branchId, productId: line.productId } },
          create: {
            tenantId,
            branchId,
            productId: line.productId,
            quantity: line.quantity,
          },
          update: { quantity: { increment: line.quantity } },
        });

        await tx.stockMovement.create({
          data: {
            tenantId,
            branchId,
            productId: line.productId,
            quantityDelta: line.quantity,
            reason: 'RETURN',
            referenceType: 'sale_void',
            referenceId: saleId,
            createdBy: actorUserId,
          },
        });
      }

      await this.audit.record(
        {
          tenantId,
          actorUserId,
          branchId,
          action: 'sale.voided',
          entityType: 'sale',
          entityId: saleId,
          metadata: {
            total: sale.total.toFixed(2),
            lineCount: sale.lines.length,
          },
        },
        tx,
      );

      return this.loadSale(tx, tenantId, branchId, saleId);
    });
  }

  private async loadSale(
    tx: Prisma.TransactionClient,
    tenantId: string,
    branchId: string,
    saleId: string,
  ): Promise<SaleView> {
    const sale = await tx.sale.findFirst({
      where: { id: saleId, tenantId, branchId },
      select: {
        id: true,
        branchId: true,
        customerId: true,
        customer: { select: { name: true } },
        status: true,
        subtotal: true,
        discountTotal: true,
        total: true,
        createdAt: true,
        lines: {
          orderBy: { id: 'asc' },
          select: {
            productId: true,
            quantity: true,
            unitPrice: true,
            discount: true,
            lineTotal: true,
            product: { select: { name: true } },
          },
        },
      },
    });

    if (!sale) {
      throw new NotFoundException('Sale not found');
    }

    return {
      id: sale.id,
      branchId: sale.branchId,
      customerId: sale.customerId,
      customerName: sale.customer?.name ?? null,
      status: sale.status,
      subtotal: sale.subtotal.toFixed(2),
      discountTotal: sale.discountTotal.toFixed(2),
      total: sale.total.toFixed(2),
      createdAt: sale.createdAt,
      lines: sale.lines.map((line) => ({
        productId: line.productId,
        productName: line.product.name,
        quantity: line.quantity.toFixed(3),
        unitPrice: line.unitPrice.toFixed(4),
        discount: line.discount.toFixed(2),
        lineTotal: line.lineTotal.toFixed(2),
      })),
    };
  }

  async create(
    tenantId: string,
    actorUserId: string,
    branchId: string,
    body: unknown,
  ): Promise<SaleView> {
    const input = parseCreateSale(body);

    return this.tenantPrisma.run(tenantId, async (tx) => {
      await this.assertBranch(tx, tenantId, branchId);

      let customerName: string | null = null;
      if (input.customerId !== undefined) {
        const customer = await tx.customer.findFirst({
          where: { id: input.customerId, tenantId },
          select: { name: true },
        });
        if (!customer) {
          throw new NotFoundException('Customer not found');
        }
        customerName = customer.name;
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
          customerId: input.customerId ?? null,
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
        customerId: input.customerId ?? null,
        customerName,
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

  /**
   * What was voided at a branch over a window, newest first.
   *
   * The sale row carries the status but not who voided it or when, because the status is a state and the act is an
   * event. The event is in the audit record, which is where this reading gets both, so a manager looking at a till
   * that keeps coming up short sees a name and a time rather than a status.
   */
  async voided(tenantId: string, branchId: string, query: unknown): Promise<VoidedSaleView[]> {
    const { from, until, limit } = parseListSalesQuery(query);

    return this.tenantPrisma.run(tenantId, async (tx) => {
      await this.assertBranch(tx, tenantId, branchId);

      const createdAt: Prisma.DateTimeFilter = {};
      if (from) {
        createdAt.gte = from;
      }
      if (until) {
        createdAt.lt = until;
      }

      const rows = await tx.sale.findMany({
        where: {
          tenantId,
          branchId,
          status: 'VOIDED',
          ...(from || until ? { createdAt } : {}),
        },
        orderBy: { createdAt: 'desc' },
        take: limit,
        select: {
          id: true,
          total: true,
          createdAt: true,
          _count: { select: { lines: true } },
        },
      });

      if (rows.length === 0) {
        return [];
      }

      const events = await tx.auditLog.findMany({
        where: {
          tenantId,
          action: 'sale.voided',
          entityId: { in: rows.map((row) => row.id) },
        },
        orderBy: { createdAt: 'asc' },
        select: {
          entityId: true,
          createdAt: true,
          actorUserId: true,
          actor: { select: { fullName: true } },
        },
      });
      const bySale = new Map(events.map((event) => [event.entityId, event]));

      return rows.map((row) => {
        const event = bySale.get(row.id);
        return {
          id: row.id,
          total: row.total.toFixed(2),
          createdAt: row.createdAt,
          lineCount: row._count.lines,
          voidedAt: event?.createdAt ?? null,
          voidedById: event?.actorUserId ?? null,
          voidedByName: event?.actor?.fullName ?? null,
        };
      });
    });
  }

  /**
   * What one customer has bought over a window, added up: how many sales, what they came to, when the last one was,
   * and the products with the quantity and the money.
   *
   * This is the reading behind "what was I given last time": the sale list answers when, this answers what. Voided
   * sales are left out, the same as everywhere else, and the products are ordered by money so the regular's main
   * medicine is the first line rather than buried.
   */
  async customerHistory(
    tenantId: string,
    customerId: string,
    query: unknown,
  ): Promise<CustomerHistoryView> {
    const { from, until } = parseListSalesQuery(query);

    return this.tenantPrisma.run(tenantId, async (tx) => {
      const customer = await tx.customer.findFirst({
        where: { id: customerId, tenantId },
        select: { id: true, name: true },
      });
      if (!customer) {
        throw new NotFoundException('Customer not found');
      }

      const createdAt: Prisma.DateTimeFilter = {};
      if (from) {
        createdAt.gte = from;
      }
      if (until) {
        createdAt.lt = until;
      }
      const inWindow = from !== undefined || until !== undefined;

      const totals = await tx.sale.aggregate({
        where: {
          tenantId,
          customerId,
          status: 'COMPLETED',
          ...(inWindow ? { createdAt } : {}),
        },
        _count: { _all: true },
        _sum: { total: true },
        _max: { createdAt: true },
      });

      const grouped = await tx.saleLine.groupBy({
        by: ['productId'],
        where: {
          tenantId,
          sale: {
            customerId,
            status: 'COMPLETED',
            ...(inWindow ? { createdAt } : {}),
          },
        },
        _sum: { quantity: true, lineTotal: true },
      });

      const products = await tx.product.findMany({
        where: { tenantId, id: { in: grouped.map((row) => row.productId) } },
        select: { id: true, name: true },
      });
      const names = new Map(products.map((product) => [product.id, product.name]));
      const zero = new Prisma.Decimal(0);

      return {
        customerId: customer.id,
        customerName: customer.name,
        from: from ?? null,
        until: until ?? null,
        saleCount: totals._count._all,
        total: (totals._sum.total ?? zero).toFixed(2),
        lastPurchaseAt: totals._max.createdAt ?? null,
        products: grouped
          .map((row) => ({
            productId: row.productId,
            productName: names.get(row.productId) ?? '',
            quantity: (row._sum.quantity ?? zero).toFixed(3),
            amount: (row._sum.lineTotal ?? zero).toFixed(2),
          }))
          .sort((left, right) => Number(right.amount) - Number(left.amount)),
      };
    });
  }
}
