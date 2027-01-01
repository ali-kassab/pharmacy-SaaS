import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { DISPLAY_TIME_ZONE, parseDateWindow } from '../common/date-window';
import {
  addDays,
  dateColumnDays,
  localDateText,
  startOfDay,
  startOfNextDay,
} from '../common/zoned-time';
import { AuditService } from '../audit/audit.service';
import { isUuid } from '../tenant/tenant-context';
import { TenantPrismaService } from '../tenant/tenant-prisma.service';
import { parseCashCount } from './cash-count.dto';

/** Money to two places, rounded half up, which is how every figure in this system is written. */
function toMoney(value: Prisma.Decimal): Prisma.Decimal {
  return value.toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
}

/** A day with more untendered sales than this is a day to fix, not a list to read: the count still says how many. */
const UNTENDERED_LIST_LIMIT = 50;

export interface DailyReportView {
  day: string;
  count: number;
  gross: string;
  discounts: string;
  net: string;
}

export interface UntenderedSaleView {
  id: string;
  createdAt: Date;
  total: string;
  createdBy: string | null;
}

export interface ProfitView {
  branchId: string;
  branchName: string;
  from: string | null;
  to: string | null;
  saleCount: number;
  gross: string;
  discounts: string;
  net: string;
  /** What the goods sold cost, at the average price the pharmacy has bought them for. */
  costOfGoods: string;
  /** What the customer was given back in the window, and what those returned goods had cost. */
  returns: { refunded: string; costOfGoods: string };
  /** Revenue from products the pharmacy has never bought, which cannot be costed and so cannot be in the profit. */
  uncostedSales: string;
  expenses: { cash: string; card: string; total: string };
  /** Net sales that could be costed, less their cost, less the branch's expenses. */
  profit: string;
  /** The same limit in words, so it travels with the response rather than with whoever read the code. */
  note: string;
}

export interface CashCountView {
  id: string;
  day: string;
  /** The window counted. The whole day for a day close, a shift for a pharmacy that changes tills. */
  periodStart: Date;
  periodEnd: Date;
  /** True when the window is the whole day, so a reader can tell a shift count from a day count. */
  wholeDay: boolean;
  countedAmount: string;
  expectedAmount: string;
  /** Counted less expected: negative is short, positive is over. */
  difference: string;
  note: string | null;
  countedBy: string | null;
  createdAt: Date;
}

export interface DayCloseView {
  branchId: string;
  branchName: string;
  day: string;
  saleCount: number;
  gross: string;
  discounts: string;
  net: string;
  firstSaleAt: Date | null;
  lastSaleAt: Date | null;
  voidCount: number;
  voidValue: string;
  stockMovementCount: number;
  /** What the counter took that day, by method, from the tenders recorded on its sales. */
  taken: { cash: string; card: string; total: string };
  /** What the counter gave back that day, by method, from the returns recorded against its sales. */
  refunded: { cash: string; card: string; storeCredit: string; total: string };
  /** What the branch paid out that day, by method: cash out of the drawer, or a card payment. */
  expenses: { cash: string; card: string; total: string };
  /**
   * What the day says should be in the drawer: cash taken, less cash refunded, less cash paid out. Store credit never
   * touches the drawer.
   */
  cashExpected: string;
  /**
   * Sales that recorded no tender, so nothing can be checked against them. They are reported rather than assumed
   * paid, because a zero that looks like a balance is a number somebody would trust.
   */
  untendered: string;
  /** True now that the tenders and the returns exist: the drawer can be checked against `cashExpected`. */
  cashReconciled: boolean;
  /**
   * The day's sales that recorded no tender, newest last and capped, so a gap can be worked through sale by sale.
   * `untenderedCount` is how many there are, which may be more than the list holds.
   */
  untenderedSales: UntenderedSaleView[];
  untenderedCount: number;
  /** The latest count of that day's drawer, if anyone counted it. */
  cashCount: CashCountView | null;
  /** Every count of that day, newest first: a shift count and a day count can both exist. */
  cashCounts: CashCountView[];
  /** The same limit in words, so it travels with the response rather than with whoever read the code. */
  note: string;
}

export interface CashierPerformanceView {
  userId: string | null;
  userName: string | null;
  saleCount: number;
  gross: string;
  discounts: string;
  net: string;
  from: Date;
  until: Date;
}

export interface SoldProductView {
  productId: string;
  productName: string;
  saleCount: number;
  quantity: string;
  amount: string;
  from: Date;
  until: Date;
}

export interface SupplierStatementEntryView {
  date: Date;
  kind: 'invoice' | 'credit_note' | 'payment';
  reference: string;
  description: string | null;
  /** What the supplier billed, when this entry is an invoice. */
  debit: string | null;
  /** What the pharmacy paid or was credited, when this entry is a payment or a credit note. */
  credit: string | null;
  /** What was owed after this entry, within the window. */
  balance: string;
}

export interface SupplierStatementView {
  supplierId: string;
  supplierName: string;
  from: Date | null;
  until: Date | null;
  openingBalance: string;
  closingBalance: string;
  entries: SupplierStatementEntryView[];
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
  constructor(
    private readonly tenantPrisma: TenantPrismaService,
    private readonly audit: AuditService,
  ) {}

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

  /**
   * One supplier's account, in date order: what they billed, what was paid, what was credited, and the balance
   * after each line. This is the page a pharmacy sends a supplier when the two disagree about what is owed.
   *
   * It counts money on the day it moved, allocated or not, because a supplier's own ledger does: a payment received
   * is a payment received whether or not the pharmacy has matched it to an invoice. That is why the closing balance
   * can sit below the payables reading while a payment waits for its paperwork, and the difference is exactly the
   * unallocated total on the payments.
   *
   * With no window it covers everything, and the opening balance is zero. With a window, the opening balance is the
   * net of everything before it, so the running balance still means something on a short statement.
   */
  async supplierStatement(
    tenantId: string,
    supplierId: string,
    query: unknown,
  ): Promise<SupplierStatementView> {
    const window = parseDateWindow(query);
    const fromDay = window.from ? localDateText(window.from, DISPLAY_TIME_ZONE) : null;
    const untilDay = window.until
      ? localDateText(new Date(window.until.getTime() - 1), DISPLAY_TIME_ZONE)
      : null;
    const dayStart = (day: string): Date => new Date(`${day}T00:00:00.000Z`);

    return this.tenantPrisma.run(tenantId, async (tx) => {
      const supplier = await tx.supplier.findFirst({
        where: { id: supplierId, tenantId },
        select: { id: true, name: true },
      });
      if (!supplier) {
        throw new NotFoundException('Supplier not found');
      }

      // Every one of the three columns is a DATE, so the window is a set of whole days and nothing else.
      const dayFilter: Prisma.DateTimeFilter = {};
      if (fromDay) {
        dayFilter.gte = dayStart(fromDay);
      }
      if (untilDay) {
        dayFilter.lte = dayStart(untilDay);
      }
      const inWindow = fromDay !== null || untilDay !== null;

      const invoices = await tx.purchaseInvoice.findMany({
        where: { tenantId, supplierId, ...(inWindow ? { invoiceDate: dayFilter } : {}) },
        select: { id: true, invoiceNumber: true, invoiceDate: true, total: true, createdAt: true },
      });
      const payments = await tx.supplierPayment.findMany({
        where: { tenantId, supplierId, ...(inWindow ? { paidOn: dayFilter } : {}) },
        select: {
          id: true,
          paidOn: true,
          amount: true,
          method: true,
          reference: true,
          note: true,
          createdAt: true,
        },
      });
      const creditNotes = await tx.purchaseCreditNote.findMany({
        where: { tenantId, supplierId, ...(inWindow ? { issuedOn: dayFilter } : {}) },
        select: {
          id: true,
          creditNumber: true,
          issuedOn: true,
          amount: true,
          reason: true,
          createdAt: true,
        },
      });

      let opening = new Prisma.Decimal(0);
      if (fromDay) {
        const before = dayStart(fromDay);
        const [billedBefore, paidBefore, creditedBefore] = await Promise.all([
          tx.purchaseInvoice.aggregate({
            where: { tenantId, supplierId, invoiceDate: { lt: before } },
            _sum: { total: true },
          }),
          tx.supplierPayment.aggregate({
            where: { tenantId, supplierId, paidOn: { lt: before } },
            _sum: { amount: true },
          }),
          tx.purchaseCreditNote.aggregate({
            where: { tenantId, supplierId, issuedOn: { lt: before } },
            _sum: { amount: true },
          }),
        ]);
        opening = (billedBefore._sum.total ?? new Prisma.Decimal(0))
          .minus(paidBefore._sum.amount ?? new Prisma.Decimal(0))
          .minus(creditedBefore._sum.amount ?? new Prisma.Decimal(0));
      }

      const order = { invoice: 0, credit_note: 1, payment: 2 } as const;
      const entries = [
        ...invoices.map((row) => ({
          date: row.invoiceDate,
          createdAt: row.createdAt,
          kind: 'invoice' as const,
          reference: row.invoiceNumber,
          description: null,
          debit: row.total,
          credit: new Prisma.Decimal(0),
        })),
        ...creditNotes.map((row) => ({
          date: row.issuedOn,
          createdAt: row.createdAt,
          kind: 'credit_note' as const,
          reference: row.creditNumber,
          description: row.reason,
          debit: new Prisma.Decimal(0),
          credit: row.amount,
        })),
        ...payments.map((row) => ({
          date: row.paidOn,
          createdAt: row.createdAt,
          kind: 'payment' as const,
          reference: row.reference ?? row.method,
          description: row.note ?? row.method,
          debit: new Prisma.Decimal(0),
          credit: row.amount,
        })),
      ].sort((left, right) => {
        const byDay = left.date.getTime() - right.date.getTime();
        if (byDay !== 0) {
          return byDay;
        }
        const byKind = order[left.kind] - order[right.kind];
        if (byKind !== 0) {
          return byKind;
        }
        const byCreated = left.createdAt.getTime() - right.createdAt.getTime();
        return byCreated !== 0 ? byCreated : left.reference.localeCompare(right.reference);
      });

      let balance = opening;
      const lines: SupplierStatementEntryView[] = entries.map((entry) => {
        balance = balance.plus(entry.debit).minus(entry.credit);
        return {
          date: entry.date,
          kind: entry.kind,
          reference: entry.reference,
          description: entry.description,
          debit: entry.kind === 'invoice' ? entry.debit.toFixed(2) : null,
          credit: entry.kind === 'invoice' ? null : entry.credit.toFixed(2),
          balance: balance.toFixed(2),
        };
      });

      return {
        supplierId: supplier.id,
        supplierName: supplier.name,
        from: window.from ?? null,
        until: window.until ?? null,
        openingBalance: opening.toFixed(2),
        closingBalance: balance.toFixed(2),
        entries: lines,
      };
    });
  }

  /**
   * What sold in a window, one row per product.
   *
   * The mirror of the purchase register: quantity out of the door and the money it took, largest first. Voided
   * sales are left out for the reason every other reading leaves them out, a voided sale is a correction and not
   * revenue, and the window is compared against the instant the sale was created, the same as the daily report, so
   * a sale at 00:30 Cairo time lands on its own day.
   */
  async soldProducts(tenantId: string, query: unknown): Promise<SoldProductView[]> {
    const parsed = parseDateWindow(query);
    const today = localDateText(new Date(), DISPLAY_TIME_ZONE);
    const from = parsed.from ?? startOfDay(addDays(today, -29), DISPLAY_TIME_ZONE);
    const until = parsed.until ?? startOfNextDay(today, DISPLAY_TIME_ZONE);

    return this.tenantPrisma.run(tenantId, async (tx) => {
      const rows = await tx.$queryRaw<
        {
          product_id: string;
          product_name: string;
          sale_count: number;
          quantity: string;
          amount: string;
        }[]
      >`
        SELECT p.id AS product_id,
               p.name AS product_name,
               count(DISTINCT s.id)::int AS sale_count,
               coalesce(sum(l.quantity), 0)::text AS quantity,
               coalesce(sum(l.line_total), 0)::text AS amount
        FROM sale_line l
        JOIN sale s ON s.id = l.sale_id
        JOIN product p ON p.id = l.product_id
        WHERE l.tenant_id = ${tenantId}::uuid
          AND s.tenant_id = ${tenantId}::uuid
          AND s.status = 'COMPLETED'
          AND s.created_at >= ${from}
          AND s.created_at < ${until}
        GROUP BY p.id, p.name
        ORDER BY sum(l.line_total) DESC, p.name ASC
      `;

      return rows.map((row) => ({
        productId: row.product_id,
        productName: row.product_name,
        saleCount: Number(row.sale_count),
        quantity: new Prisma.Decimal(row.quantity).toFixed(3),
        amount: new Prisma.Decimal(row.amount).toFixed(2),
        from,
        until,
      }));
    });
  }

  /**
   * Who took what in a window, one row per user who recorded a sale.
   *
   * This is the reading a shift handover and a commission argument both need, and it reads the user the sale already
   * records rather than a new column. A sale with no recorded user is kept as a row with no name: dropping it would
   * make the rows add up to less than the day's takings, and money that vanishes from a report is worse than money
   * with no name on it.
   */
  async cashiers(tenantId: string, query: unknown): Promise<CashierPerformanceView[]> {
    const parsed = parseDateWindow(query);
    const today = localDateText(new Date(), DISPLAY_TIME_ZONE);
    const from = parsed.from ?? startOfDay(addDays(today, -29), DISPLAY_TIME_ZONE);
    const until = parsed.until ?? startOfNextDay(today, DISPLAY_TIME_ZONE);

    return this.tenantPrisma.run(tenantId, async (tx) => {
      const rows = await tx.$queryRaw<
        {
          user_id: string | null;
          user_name: string | null;
          sale_count: number;
          gross: string;
          discounts: string;
          net: string;
        }[]
      >`
        SELECT u.id AS user_id,
               u.full_name AS user_name,
               count(*)::int AS sale_count,
               coalesce(sum(s.subtotal), 0)::text AS gross,
               coalesce(sum(s.discount_total), 0)::text AS discounts,
               coalesce(sum(s.total), 0)::text AS net
        FROM sale s
        LEFT JOIN "user" u ON u.id = s.created_by
        WHERE s.tenant_id = ${tenantId}::uuid
          AND s.status = 'COMPLETED'
          AND s.created_at >= ${from}
          AND s.created_at < ${until}
        GROUP BY u.id, u.full_name
        ORDER BY sum(s.total) DESC, u.full_name ASC NULLS LAST
      `;

      return rows.map((row) => ({
        userId: row.user_id,
        userName: row.user_name,
        saleCount: Number(row.sale_count),
        gross: new Prisma.Decimal(row.gross).toFixed(2),
        discounts: new Prisma.Decimal(row.discounts).toFixed(2),
        net: new Prisma.Decimal(row.net).toFixed(2),
        from,
        until,
      }));
    });
  }

  /**
   * One branch's day, gathered for the moment the till is counted: what was taken, what was voided, and how much the
   * shelf moved.
   *
   * The voids are counted on the day they were performed, not the day of the sale they corrected, because a till is
   * counted at the end of a shift and a mistake made tonight is tonight's. That is why the void figure comes from the
   * audit record, which holds the act, rather than from the sale row, which holds only the status.
   *
   * The day is a Cairo day and defaults to today.
   */
  async dayClose(tenantId: string, branchId: string, query: unknown): Promise<DayCloseView> {
    const raw = (typeof query === 'object' && query !== null ? query : {}) as Record<
      string,
      unknown
    >;
    const rawDay = typeof raw.date === 'string' ? raw.date.trim() : '';
    const today = localDateText(new Date(), DISPLAY_TIME_ZONE);
    const day = rawDay === '' ? today : rawDay;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(new Date(`${day}T00:00:00Z`).getTime())) {
      throw new BadRequestException(['date must be a calendar date like 2026-12-25']);
    }

    const from = startOfDay(day, DISPLAY_TIME_ZONE);
    const until = startOfNextDay(day, DISPLAY_TIME_ZONE);

    return this.tenantPrisma.run(tenantId, async (tx) => {
      const branch = await tx.branch.findFirst({
        where: { id: branchId, tenantId },
        select: { id: true, name: true },
      });
      if (!branch) {
        throw new NotFoundException('Branch not found');
      }

      const sales = await tx.sale.aggregate({
        where: { tenantId, branchId, status: 'COMPLETED', createdAt: { gte: from, lt: until } },
        _count: { _all: true },
        _sum: { subtotal: true, discountTotal: true, total: true },
        _min: { createdAt: true },
        _max: { createdAt: true },
      });

      // A void counts on the day it was performed, not on the day of the sale it corrected: a till is counted at the
      // end of a shift, so a mistake made tonight belongs to tonight's close even when the sale was yesterday's.
      // That is why this reads the audit record, which holds the act, and not the sale row, which holds a status.
      const voids = await tx.auditLog.findMany({
        where: {
          tenantId,
          branchId,
          action: 'sale.voided',
          createdAt: { gte: from, lt: until },
        },
        select: { metadata: true },
      });
      const voidValue = voids.reduce((running, entry) => {
        const metadata = entry.metadata as { total?: string } | null;
        const total = metadata?.total;
        return typeof total === 'string' ? running.plus(new Prisma.Decimal(total)) : running;
      }, new Prisma.Decimal(0));

      const movements = await tx.stockMovement.count({
        where: { tenantId, branchId, createdAt: { gte: from, lt: until } },
      });

      const drawer = await this.drawerFigures(tx, tenantId, branchId, from, until);
      const zero = new Prisma.Decimal(0);
      const net = sales._sum.total ?? zero;

      const untendered = await tx.sale.findMany({
        where: {
          tenantId,
          branchId,
          status: 'COMPLETED',
          createdAt: { gte: from, lt: until },
          payments: { none: {} },
        },
        orderBy: { createdAt: 'asc' },
        take: UNTENDERED_LIST_LIMIT,
        select: { id: true, createdAt: true, total: true, createdBy: true },
      });
      const untenderedCount = await tx.sale.count({
        where: {
          tenantId,
          branchId,
          status: 'COMPLETED',
          createdAt: { gte: from, lt: until },
          payments: { none: {} },
        },
      });

      const counts = await tx.cashCount.findMany({
        where: { tenantId, branchId, day: new Date(`${day}T00:00:00.000Z`) },
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          day: true,
          periodStart: true,
          periodEnd: true,
          countedAmount: true,
          expectedAmount: true,
          difference: true,
          note: true,
          countedBy: true,
          createdAt: true,
        },
      });

      const counted = await tx.cashCount.findFirst({
        where: { tenantId, branchId, day: new Date(`${day}T00:00:00.000Z`) },
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          day: true,
          periodStart: true,
          periodEnd: true,
          countedAmount: true,
          expectedAmount: true,
          difference: true,
          note: true,
          countedBy: true,
          createdAt: true,
        },
      });

      return {
        branchId: branch.id,
        branchName: branch.name,
        day,
        saleCount: sales._count._all,
        gross: (sales._sum.subtotal ?? zero).toFixed(2),
        discounts: (sales._sum.discountTotal ?? zero).toFixed(2),
        net: (sales._sum.total ?? zero).toFixed(2),
        firstSaleAt: sales._min.createdAt ?? null,
        lastSaleAt: sales._max.createdAt ?? null,
        voidCount: voids.length,
        voidValue: voidValue.toFixed(2),
        stockMovementCount: movements,
        taken: {
          cash: drawer.cashTaken.toFixed(2),
          card: drawer.cardTaken.toFixed(2),
          total: drawer.takenTotal.toFixed(2),
        },
        refunded: {
          cash: drawer.cashRefunded.toFixed(2),
          card: drawer.cardRefunded.toFixed(2),
          storeCredit: drawer.creditRefunded.toFixed(2),
          total: drawer.cashRefunded
            .plus(drawer.cardRefunded)
            .plus(drawer.creditRefunded)
            .toFixed(2),
        },
        expenses: {
          cash: drawer.cashSpent.toFixed(2),
          card: drawer.cardSpent.toFixed(2),
          total: drawer.cashSpent.plus(drawer.cardSpent).toFixed(2),
        },
        cashExpected: drawer.cashExpected.toFixed(2),
        untendered: Prisma.Decimal.max(net.minus(drawer.takenTotal), new Prisma.Decimal(0)).toFixed(
          2,
        ),
        untenderedSales: untendered.map((row) => ({
          id: row.id,
          createdAt: row.createdAt,
          total: row.total.toFixed(2),
          createdBy: row.createdBy,
        })),
        untenderedCount,
        cashReconciled: true,
        cashCount: counted === null ? null : this.toCashCountView(counted, day),
        cashCounts: counts.map((row) => this.toCashCountView(row, day)),
        note: 'Cash expected is cash taken, less cash refunded, less cash paid out. Card and store credit never touch the drawer. Sales that recorded no tender are counted in untendered and cannot be checked.',
      };
    });
  }

  /**
   * What the branch made: its takings less what the goods cost and less what it paid out.
   *
   * The cost is an estimate and says so. A pharmacy does not record the cost of each box as it sells it, so the figure
   * comes from the average price it has paid for that product across its purchase invoices. A product the pharmacy has
   * never bought has no cost at all, and its revenue is reported as uncosted rather than counted as pure profit, because
   * a product with no cost is a gap in the books and not a margin.
   *
   * Expenses are the branch's own for the window, by the day they were spent.
   */
  async profit(tenantId: string, branchId: string, query: unknown): Promise<ProfitView> {
    const window = parseDateWindow(query);
    const today = localDateText(new Date(), DISPLAY_TIME_ZONE);
    const from = window.from ?? startOfDay(today, DISPLAY_TIME_ZONE);
    const until = window.until ?? startOfNextDay(today, DISPLAY_TIME_ZONE);

    return this.tenantPrisma.run(tenantId, async (tx) => {
      const branch = await tx.branch.findFirst({
        where: { id: branchId, tenantId },
        select: { id: true, name: true },
      });
      if (!branch) {
        throw new NotFoundException('Branch not found');
      }

      const sold = await tx.saleLine.findMany({
        where: {
          tenantId,
          sale: { branchId, status: 'COMPLETED', createdAt: { gte: from, lt: until } },
        },
        select: { productId: true, quantity: true, lineTotal: true },
      });

      const sales = await tx.sale.aggregate({
        where: { tenantId, branchId, status: 'COMPLETED', createdAt: { gte: from, lt: until } },
        _count: { _all: true },
        _sum: { subtotal: true, discountTotal: true, total: true },
      });

      // The average price paid for each product, across every purchase invoice the pharmacy has. The line total over the
      // quantity is the same arithmetic as the unit cost weighted by what was bought, and it is one query.
      const bought = await tx.purchaseInvoiceLine.groupBy({
        by: ['productId'],
        where: { tenantId },
        _sum: { quantity: true, lineTotal: true },
      });
      const averageCost = new Map<string, Prisma.Decimal>();
      for (const row of bought) {
        const quantity = row._sum.quantity ?? new Prisma.Decimal(0);
        const total = row._sum.lineTotal ?? new Prisma.Decimal(0);
        if (quantity.greaterThan(0)) {
          averageCost.set(row.productId, total.div(quantity));
        }
      }

      let costOfGoods = new Prisma.Decimal(0);
      let uncostedSales = new Prisma.Decimal(0);
      for (const line of sold) {
        const cost = averageCost.get(line.productId);
        if (cost === undefined) {
          uncostedSales = uncostedSales.plus(line.lineTotal);
          continue;
        }
        costOfGoods = costOfGoods.plus(line.quantity.mul(cost));
      }

      // A return takes revenue back and puts the goods back on the shelf, so both sides of the profit move: the refund
      // comes off the takings and the returned goods come off the cost. A returned product the pharmacy never bought
      // takes its revenue out of the uncosted side, which is where that revenue went in.
      const returned = await tx.saleReturn.findMany({
        where: { tenantId, branchId, createdAt: { gte: from, lt: until } },
        select: {
          refundAmount: true,
          lines: { select: { productId: true, quantity: true, lineTotal: true } },
        },
      });
      let refunded = new Prisma.Decimal(0);
      let returnedCost = new Prisma.Decimal(0);
      let uncostedReturns = new Prisma.Decimal(0);
      for (const entry of returned) {
        refunded = refunded.plus(entry.refundAmount);
        for (const line of entry.lines) {
          const cost = averageCost.get(line.productId);
          if (cost === undefined) {
            uncostedReturns = uncostedReturns.plus(line.lineTotal);
            continue;
          }
          returnedCost = returnedCost.plus(line.quantity.mul(cost));
        }
      }

      const spentDays = dateColumnDays(from, until, DISPLAY_TIME_ZONE);
      const expenses = await tx.expense.findMany({
        where: { tenantId, branchId, spentOn: { gte: spentDays.from, lte: spentDays.until } },
        select: { method: true, amount: true },
      });
      const cashSpent = expenses
        .filter((row) => row.method === 'CASH')
        .reduce((sum, row) => sum.plus(row.amount), new Prisma.Decimal(0));
      const cardSpent = expenses
        .filter((row) => row.method === 'CARD')
        .reduce((sum, row) => sum.plus(row.amount), new Prisma.Decimal(0));

      const zero = new Prisma.Decimal(0);
      const gross = sales._sum.subtotal ?? zero;
      const discounts = sales._sum.discountTotal ?? zero;
      const net = sales._sum.total ?? zero;
      const netAfterReturns = net.minus(refunded);
      const uncostedAfterReturns = Prisma.Decimal.max(
        uncostedSales.minus(uncostedReturns),
        new Prisma.Decimal(0),
      );
      const costed = netAfterReturns.minus(uncostedAfterReturns);
      const goodsCost = toMoney(Prisma.Decimal.max(costOfGoods.minus(returnedCost), zero));
      const profit = costed.minus(goodsCost).minus(cashSpent).minus(cardSpent);

      return {
        branchId: branch.id,
        branchName: branch.name,
        from: window.from === undefined ? null : window.from.toISOString(),
        to: window.until === undefined ? null : window.until.toISOString(),
        saleCount: sales._count._all,
        gross: gross.toFixed(2),
        discounts: discounts.toFixed(2),
        net: net.toFixed(2),
        costOfGoods: goodsCost.toFixed(2),
        returns: { refunded: refunded.toFixed(2), costOfGoods: toMoney(returnedCost).toFixed(2) },
        uncostedSales: uncostedSales.toFixed(2),
        expenses: {
          cash: cashSpent.toFixed(2),
          card: cardSpent.toFixed(2),
          total: cashSpent.plus(cardSpent).toFixed(2),
        },
        profit: profit.toFixed(2),
        note: 'Estimated: the cost of goods is the average price the pharmacy has paid for each product across its purchase invoices, less the cost of what came back. Sales of products never bought are reported as uncosted and left out of the profit. Refunds given in the window come off the takings.',
      };
    });
  }

  /**
   * Records what was counted in the drawer, against what the day says should be there.
   *
   * The expected figure is computed here rather than accepted from the counter, and copied onto the row, so a count
   * keeps saying what it was checked against even after later corrections to the day.
   */
  async recordCashCount(
    tenantId: string,
    actorUserId: string,
    branchId: string,
    body: unknown,
  ): Promise<CashCountView> {
    const input = parseCashCount(body);
    const today = localDateText(new Date(), DISPLAY_TIME_ZONE);
    const day = input.date ?? today;
    const dayFrom = startOfDay(day, DISPLAY_TIME_ZONE);
    const dayUntil = startOfNextDay(day, DISPLAY_TIME_ZONE);
    // A shift is a window inside the day, given as times of day in the pharmacy's timezone. Cairo moves its clocks at
    // midnight, so a window inside one day needs no offset arithmetic beyond the day's own start.
    const from =
      input.from === undefined
        ? dayFrom
        : new Date(dayFrom.getTime() + minutesOfDay(input.from) * 60000);
    const until =
      input.until === undefined
        ? dayUntil
        : new Date(dayFrom.getTime() + minutesOfDay(input.until) * 60000);

    return this.tenantPrisma.run(tenantId, async (tx) => {
      const branch = await tx.branch.findFirst({
        where: { id: branchId, tenantId },
        select: { id: true },
      });
      if (!branch) {
        throw new NotFoundException('Branch not found');
      }

      const drawer = await this.drawerFigures(tx, tenantId, branchId, from, until);
      const counted = new Prisma.Decimal(input.countedAmount);

      const created = await tx.cashCount.create({
        data: {
          tenantId,
          branchId,
          day: new Date(`${day}T00:00:00.000Z`),
          periodStart: from,
          periodEnd: until,
          countedAmount: counted,
          expectedAmount: drawer.cashExpected,
          difference: counted.minus(drawer.cashExpected),
          note: input.note ?? null,
          countedBy: actorUserId,
        },
        select: {
          id: true,
          day: true,
          periodStart: true,
          periodEnd: true,
          countedAmount: true,
          expectedAmount: true,
          difference: true,
          note: true,
          countedBy: true,
          createdAt: true,
        },
      });

      await this.audit.record(
        {
          tenantId,
          branchId,
          actorUserId,
          action: 'cash_count.recorded',
          entityType: 'cash_count',
          entityId: created.id,
          metadata: {
            day,
            counted: created.countedAmount.toFixed(2),
            expected: created.expectedAmount.toFixed(2),
            difference: created.difference.toFixed(2),
          },
        },
        tx,
      );

      return this.toCashCountView(created, day);
    });
  }

  /**
   * What the drawer should hold for a window, from the tenders and the refunds.
   *
   * The tenders are those of the window's completed sales: a voided sale keeps its rows, so the status filter is what
   * keeps the money it took out of the expectation. Returns count on the day they were given, not the day of the sale
   * they came from, for the same reason voids do: a drawer is counted at the end of a shift.
   */
  private async drawerFigures(
    tx: Prisma.TransactionClient,
    tenantId: string,
    branchId: string,
    from: Date,
    until: Date,
  ): Promise<{
    cashTaken: Prisma.Decimal;
    cardTaken: Prisma.Decimal;
    takenTotal: Prisma.Decimal;
    cashRefunded: Prisma.Decimal;
    cardRefunded: Prisma.Decimal;
    creditRefunded: Prisma.Decimal;
    cashSpent: Prisma.Decimal;
    cardSpent: Prisma.Decimal;
    cashExpected: Prisma.Decimal;
  }> {
    const tenders = await tx.salePayment.findMany({
      where: {
        tenantId,
        sale: { branchId, status: 'COMPLETED', createdAt: { gte: from, lt: until } },
      },
      select: { method: true, amount: true },
    });
    const refunds = await tx.saleReturn.findMany({
      where: { tenantId, branchId, createdAt: { gte: from, lt: until } },
      select: { refundMethod: true, refundAmount: true },
    });
    // Expenses are dated by the day they were spent, not the moment they were entered: a receipt from yesterday is
    // yesterday's money, even when the counter types it in this morning. The column is a DATE, so the window is turned
    // into whole display-timezone days first: comparing a DATE with an instant truncates the instant and shifts the
    // window by a day.
    const spentDays = dateColumnDays(from, until, DISPLAY_TIME_ZONE);
    const expenses = await tx.expense.findMany({
      where: {
        tenantId,
        branchId,
        spentOn: { gte: spentDays.from, lte: spentDays.until },
      },
      select: { method: true, amount: true },
    });

    const sum = (amounts: Prisma.Decimal[]): Prisma.Decimal =>
      amounts.reduce((running, amount) => running.plus(amount), new Prisma.Decimal(0));

    const cashTaken = sum(tenders.filter((row) => row.method === 'CASH').map((row) => row.amount));
    const cardTaken = sum(tenders.filter((row) => row.method === 'CARD').map((row) => row.amount));
    const cashRefunded = sum(
      refunds.filter((row) => row.refundMethod === 'CASH').map((row) => row.refundAmount),
    );
    const cardRefunded = sum(
      refunds.filter((row) => row.refundMethod === 'CARD').map((row) => row.refundAmount),
    );
    const creditRefunded = sum(
      refunds.filter((row) => row.refundMethod === 'STORE_CREDIT').map((row) => row.refundAmount),
    );
    const cashSpent = sum(expenses.filter((row) => row.method === 'CASH').map((row) => row.amount));
    const cardSpent = sum(expenses.filter((row) => row.method === 'CARD').map((row) => row.amount));

    return {
      cashTaken,
      cardTaken,
      takenTotal: cashTaken.plus(cardTaken),
      cashRefunded,
      cardRefunded,
      creditRefunded,
      cashSpent,
      cardSpent,
      cashExpected: cashTaken.minus(cashRefunded).minus(cashSpent),
    };
  }

  private toCashCountView(
    row: {
      id: string;
      day: Date;
      periodStart: Date;
      periodEnd: Date;
      countedAmount: Prisma.Decimal;
      expectedAmount: Prisma.Decimal;
      difference: Prisma.Decimal;
      note: string | null;
      countedBy: string | null;
      createdAt: Date;
    },
    day: string,
  ): CashCountView {
    const dayFrom = startOfDay(day, DISPLAY_TIME_ZONE);
    const dayUntil = startOfNextDay(day, DISPLAY_TIME_ZONE);
    return {
      id: row.id,
      day: row.day.toISOString().slice(0, 10),
      periodStart: row.periodStart,
      periodEnd: row.periodEnd,
      wholeDay:
        row.periodStart.getTime() === dayFrom.getTime() &&
        row.periodEnd.getTime() === dayUntil.getTime(),
      countedAmount: row.countedAmount.toFixed(2),
      expectedAmount: row.expectedAmount.toFixed(2),
      difference: row.difference.toFixed(2),
      note: row.note,
      countedBy: row.countedBy,
      createdAt: row.createdAt,
    };
  }
}

/** Minutes from midnight for a time of day the DTO has already validated. */
function minutesOfDay(text: string): number {
  const [hours, minutes] = text.split(':');
  return Number(hours) * 60 + Number(minutes);
}
