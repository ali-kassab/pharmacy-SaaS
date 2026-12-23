import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { DISPLAY_TIME_ZONE, parseDateWindow } from '../common/date-window';
import { addDays, localDateText, startOfDay, startOfNextDay } from '../common/zoned-time';
import { TenantPrismaService } from '../tenant/tenant-prisma.service';

export interface DailyReportView {
  day: string;
  count: number;
  gross: string;
  discounts: string;
  net: string;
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
}
