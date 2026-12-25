import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { DISPLAY_TIME_ZONE, parseDateWindow } from '../common/date-window';
import { addDays, localDateText, startOfDay, startOfNextDay } from '../common/zoned-time';
import { isUuid } from '../tenant/tenant-context';
import { TenantPrismaService } from '../tenant/tenant-prisma.service';

export interface DailyReportView {
  day: string;
  count: number;
  gross: string;
  discounts: string;
  net: string;
}

export interface PurchaseRegisterView {
  supplierId: string;
  supplierName: string;
  productId: string;
  productName: string;
  invoiceCount: number;
  quantity: string;
  amount: string;
  from: Date;
  until: Date;
}

export interface SupplierPayablesView {
  supplierId: string;
  supplierName: string;
  invoiceCount: number;
  billed: string;
  paid: string;
  credited: string;
  outstanding: string;
}

export interface BranchPerformanceView {
  branchId: string;
  branchName: string;
  count: number;
  gross: string;
  discounts: string;
  net: string;
  from: Date;
  until: Date;
}

/**
 * Branch performance: what each branch took in a window, which is the figure a manager compares across
 * branches.
 *
 * With no window given it covers the last thirty Cairo days ending today, the same default as the daily
 * sales report, so the two screens agree without the caller sending dates. Voided sales are excluded for
 * the same reason as everywhere else: a voided sale is a correction, not revenue.
 *
 * Branches with no sales in the window are left out. A branch that sold nothing is visible in the branch
 * list; filling zeros here would blur the difference between "no sales" and "not reported".
 */
@Injectable()
export class ReportsService {
  constructor(private readonly tenantPrisma: TenantPrismaService) {}

  /**
   * The whole pharmacy's takings, one row per Cairo day, newest day first.
   *
   * The grouping happens in the database with `AT TIME ZONE`, so a sale at 00:30 Cairo time lands on its
   * own day rather than the UTC day before, and the sums stay in numeric. Days with no sales are left out
   * rather than filled with zeros, the same rule as the branch reading.
   */
  async dailySales(tenantId: string, query: unknown): Promise<DailyReportView[]> {
    const parsed = parseDateWindow(query);
    const today = localDateText(new Date(), DISPLAY_TIME_ZONE);
    const from = parsed.from ?? startOfDay(addDays(today, -29), DISPLAY_TIME_ZONE);
    const until = parsed.until ?? startOfNextDay(today, DISPLAY_TIME_ZONE);

    return this.tenantPrisma.run(tenantId, async (tx) => {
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

  async branchPerformance(tenantId: string, query: unknown): Promise<BranchPerformanceView[]> {
    const parsed = parseDateWindow(query);
    const today = localDateText(new Date(), DISPLAY_TIME_ZONE);
    const from = parsed.from ?? startOfDay(addDays(today, -29), DISPLAY_TIME_ZONE);
    const until = parsed.until ?? startOfNextDay(today, DISPLAY_TIME_ZONE);

    return this.tenantPrisma.run(tenantId, async (tx) => {
      const grouped = await tx.sale.groupBy({
        by: ['branchId'],
        where: {
          tenantId,
          status: 'COMPLETED',
          createdAt: { gte: from, lt: until },
        },
        _count: { _all: true },
        _sum: { subtotal: true, discountTotal: true, total: true },
      });

      if (grouped.length === 0) {
        return [];
      }

      const branches = await tx.branch.findMany({
        where: { tenantId, id: { in: grouped.map((row) => row.branchId) } },
        select: { id: true, name: true },
      });
      const names = new Map(branches.map((branch) => [branch.id, branch.name]));
      const zero = new Prisma.Decimal(0);

      return grouped
        .map((row) => ({
          branchId: row.branchId,
          branchName: names.get(row.branchId) ?? '',
          count: row._count._all,
          gross: (row._sum.subtotal ?? zero).toFixed(2),
          discounts: (row._sum.discountTotal ?? zero).toFixed(2),
          net: (row._sum.total ?? zero).toFixed(2),
          from,
          until,
        }))
        .sort((left, right) => Number(right.net) - Number(left.net));
    });
  }

  /**
   * What each supplier is owed: their invoices, what has been paid and what has been credited, and the rest.
   *
   * This is the figure a pharmacy acts on when it pays a supplier, and until now it could only be worked out by
   * opening three tables. It reads invoices only, so an order that has not been invoiced is not a debt.
   *
   * The subtraction happens per supplier rather than per invoice, so a credit or an overpayment left on one
   * invoice reduces what another invoice of the same supplier owes: the pharmacy pays the supplier, not the
   * invoice. The figure never goes below zero, and a supplier whose invoices, payments and credits all come to
   * nothing is left out rather than listed at zero.
   */
  async payables(tenantId: string, query: unknown): Promise<SupplierPayablesView[]> {
    const raw = (typeof query === 'object' && query !== null ? query : {}) as Record<
      string,
      unknown
    >;
    const supplierId = typeof raw.supplierId === 'string' ? raw.supplierId.trim() : '';
    if (supplierId !== '' && !isUuid(supplierId)) {
      throw new BadRequestException(['supplierId must be a UUID']);
    }

    return this.tenantPrisma.run(tenantId, async (tx) => {
      const rows = await tx.$queryRaw<
        {
          supplier_id: string;
          supplier_name: string;
          invoice_count: number;
          billed: string;
          paid: string;
          credited: string;
          outstanding: string;
        }[]
      >`
        WITH billed AS (
          SELECT supplier_id, count(*)::int AS invoice_count, coalesce(sum(total), 0) AS total
          FROM purchase_invoice
          WHERE tenant_id = ${tenantId}::uuid
          GROUP BY supplier_id
        ), paid AS (
          SELECT p.supplier_id, coalesce(sum(a.amount), 0) AS total
          FROM supplier_payment_allocation a
          JOIN supplier_payment p ON p.id = a.payment_id
          WHERE a.tenant_id = ${tenantId}::uuid
          GROUP BY p.supplier_id
        ), credited AS (
          SELECT supplier_id, coalesce(sum(amount), 0) AS total
          FROM purchase_credit_note
          WHERE tenant_id = ${tenantId}::uuid
          GROUP BY supplier_id
        )
        SELECT s.id AS supplier_id,
               s.name AS supplier_name,
               coalesce(b.invoice_count, 0)::int AS invoice_count,
               coalesce(b.total, 0)::text AS billed,
               coalesce(p.total, 0)::text AS paid,
               coalesce(c.total, 0)::text AS credited,
               greatest(coalesce(b.total, 0) - coalesce(p.total, 0) - coalesce(c.total, 0), 0)::text
                 AS outstanding
        FROM supplier s
        LEFT JOIN billed b ON b.supplier_id = s.id
        LEFT JOIN paid p ON p.supplier_id = s.id
        LEFT JOIN credited c ON c.supplier_id = s.id
        WHERE s.tenant_id = ${tenantId}::uuid
          AND (${supplierId === '' ? null : supplierId}::uuid IS NULL
               OR s.id = ${supplierId === '' ? null : supplierId}::uuid)
          AND (b.supplier_id IS NOT NULL OR p.supplier_id IS NOT NULL OR c.supplier_id IS NOT NULL)
        ORDER BY greatest(coalesce(b.total, 0) - coalesce(p.total, 0) - coalesce(c.total, 0), 0) DESC,
                 s.name ASC
      `;

      return rows.map((row) => ({
        supplierId: row.supplier_id,
        supplierName: row.supplier_name,
        invoiceCount: Number(row.invoice_count),
        billed: new Prisma.Decimal(row.billed).toFixed(2),
        paid: new Prisma.Decimal(row.paid).toFixed(2),
        credited: new Prisma.Decimal(row.credited).toFixed(2),
        outstanding: new Prisma.Decimal(row.outstanding).toFixed(2),
      }));
    });
  }
  /**
   * What was bought in a window, one row per supplier and product.
   *
   * This is the purchase side of the takings report: not what is owed, but what came in and what it cost. It reads
   * the invoice lines, so an order that has not been invoiced is not here, and it is gross of credit notes, because
   * a register records the buying and the credit note is the correction of it, kept in its own table.
   *
   * The invoice date is a DATE column, so both ends of the window are turned into whole Cairo days before the
   * comparison; comparing a date with an instant truncates the instant and shifts the window by a day.
   */
  async purchases(tenantId: string, query: unknown): Promise<PurchaseRegisterView[]> {
    const parsed = parseDateWindow(query);
    const today = localDateText(new Date(), DISPLAY_TIME_ZONE);
    const from = parsed.from ?? startOfDay(addDays(today, -29), DISPLAY_TIME_ZONE);
    const until = parsed.until ?? startOfNextDay(today, DISPLAY_TIME_ZONE);
    const fromDay = localDateText(from, DISPLAY_TIME_ZONE);
    const untilDay = localDateText(new Date(until.getTime() - 1), DISPLAY_TIME_ZONE);

    return this.tenantPrisma.run(tenantId, async (tx) => {
      const rows = await tx.$queryRaw<
        {
          supplier_id: string;
          supplier_name: string;
          product_id: string;
          product_name: string;
          invoice_count: number;
          quantity: string;
          amount: string;
        }[]
      >`
        SELECT s.id AS supplier_id,
               s.name AS supplier_name,
               p.id AS product_id,
               p.name AS product_name,
               count(DISTINCT i.id)::int AS invoice_count,
               coalesce(sum(l.quantity), 0)::text AS quantity,
               coalesce(sum(l.line_total), 0)::text AS amount
        FROM purchase_invoice_line l
        JOIN purchase_invoice i ON i.id = l.purchase_invoice_id
        JOIN supplier s ON s.id = i.supplier_id
        JOIN product p ON p.id = l.product_id
        WHERE l.tenant_id = ${tenantId}::uuid
          AND i.tenant_id = ${tenantId}::uuid
          AND i.invoice_date >= ${fromDay}::date
          AND i.invoice_date <= ${untilDay}::date
        GROUP BY s.id, s.name, p.id, p.name
        ORDER BY sum(l.line_total) DESC, s.name ASC, p.name ASC
      `;

      return rows.map((row) => ({
        supplierId: row.supplier_id,
        supplierName: row.supplier_name,
        productId: row.product_id,
        productName: row.product_name,
        invoiceCount: Number(row.invoice_count),
        quantity: new Prisma.Decimal(row.quantity).toFixed(3),
        amount: new Prisma.Decimal(row.amount).toFixed(2),
        from,
        until,
      }));
    });
  }
}
