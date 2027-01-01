import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { DISPLAY_TIME_ZONE, asQuery, parseDateWindow, parseLimit } from '../common/date-window';
import { dateColumnDays, localDateText } from '../common/zoned-time';
import { AuditService } from '../audit/audit.service';
import { TenantPrismaService } from '../tenant/tenant-prisma.service';
import { parseCreateExpense } from './expenses.dto';

export interface ExpenseView {
  id: string;
  branchId: string;
  category: string;
  amount: string;
  method: string;
  spentOn: string;
  note: string | null;
  createdBy: string | null;
  createdAt: Date;
}

export interface ExpenseList {
  count: number;
  total: string;
  cashTotal: string;
  cardTotal: string;
  expenses: ExpenseView[];
}

/**
 * What the pharmacy paid out, at one branch.
 *
 * An expense is a record rather than an edit, the same as every other money record here: a wrong one is corrected by
 * another record. The day close reads the cash ones, because cash out of the drawer changes what should be in it.
 */
@Injectable()
export class ExpensesService {
  constructor(
    private readonly tenantPrisma: TenantPrismaService,
    private readonly audit: AuditService,
  ) {}

  async list(tenantId: string, branchId: string, query: unknown): Promise<ExpenseList> {
    const problems: string[] = [];
    const window = parseDateWindow(query);
    const limit = parseLimit(asQuery(query).limit, 100, 200, problems);
    if (problems.length > 0) {
      throw new BadRequestException(problems);
    }

    return this.tenantPrisma.run(tenantId, async (tx) => {
      await this.assertBranch(tx, tenantId, branchId);

      const rows = await tx.expense.findMany({
        where: {
          tenantId,
          branchId,
          ...(window.from === undefined && window.until === undefined
            ? {}
            : {
                spentOn: expenseDays(window.from, window.until),
              }),
        },
        orderBy: [{ spentOn: 'desc' }, { createdAt: 'desc' }],
        take: limit,
        select: {
          id: true,
          branchId: true,
          category: true,
          amount: true,
          method: true,
          spentOn: true,
          note: true,
          createdBy: true,
          createdAt: true,
        },
      });

      const total = rows.reduce((sum, row) => sum.plus(row.amount), new Prisma.Decimal(0));
      const cashTotal = rows
        .filter((row) => row.method === 'CASH')
        .reduce((sum, row) => sum.plus(row.amount), new Prisma.Decimal(0));
      const cardTotal = rows
        .filter((row) => row.method === 'CARD')
        .reduce((sum, row) => sum.plus(row.amount), new Prisma.Decimal(0));

      return {
        count: rows.length,
        total: total.toFixed(2),
        cashTotal: cashTotal.toFixed(2),
        cardTotal: cardTotal.toFixed(2),
        expenses: rows.map((row) => this.toView(row)),
      };
    });
  }

  async create(
    tenantId: string,
    actorUserId: string,
    branchId: string,
    body: unknown,
  ): Promise<ExpenseView> {
    const input = parseCreateExpense(body);
    const spentOn = input.spentOn ?? localDateText(new Date(), DISPLAY_TIME_ZONE);

    return this.tenantPrisma.run(tenantId, async (tx) => {
      await this.assertBranch(tx, tenantId, branchId);

      const created = await tx.expense.create({
        data: {
          tenantId,
          branchId,
          category: input.category,
          amount: new Prisma.Decimal(input.amount),
          method: input.method,
          spentOn: new Date(`${spentOn}T00:00:00.000Z`),
          note: input.note ?? null,
          createdBy: actorUserId,
        },
        select: {
          id: true,
          branchId: true,
          category: true,
          amount: true,
          method: true,
          spentOn: true,
          note: true,
          createdBy: true,
          createdAt: true,
        },
      });

      // Money leaving the drawer is a sensitive act, so it goes in the audit log as well as the expense row: the
      // branch's activity reading is where a manager looks for it, and it would not be there otherwise.
      await this.audit.record(
        {
          tenantId,
          branchId,
          actorUserId,
          action: 'expense.recorded',
          entityType: 'expense',
          entityId: created.id,
          metadata: { category: created.category, amount: created.amount.toFixed(2) },
        },
        tx,
      );

      return this.toView(created);
    });
  }

  private toView(row: {
    id: string;
    branchId: string;
    category: string;
    amount: Prisma.Decimal;
    method: string;
    spentOn: Date;
    note: string | null;
    createdBy: string | null;
    createdAt: Date;
  }): ExpenseView {
    return {
      id: row.id,
      branchId: row.branchId,
      category: row.category,
      amount: row.amount.toFixed(2),
      method: row.method,
      spentOn: row.spentOn.toISOString().slice(0, 10),
      note: row.note,
      createdBy: row.createdBy,
      createdAt: row.createdAt,
    };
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
}

/**
 * The day bounds of an expense window, from whichever ends the caller gave.
 *
 * `spent_on` is a `DATE`, so an open-ended window still needs whole days on the side it has: a window that ends at an
 * instant would otherwise drop the last day's expenses.
 */
function expenseDays(from: Date | undefined, until: Date | undefined): { gte?: Date; lte?: Date } {
  const today = localDateText(new Date(), DISPLAY_TIME_ZONE);
  const first = from ?? new Date(`${today}T00:00:00.000Z`);
  const last = until ?? new Date(`${today}T00:00:00.000Z`);
  const days = dateColumnDays(first, last, DISPLAY_TIME_ZONE);
  return {
    ...(from === undefined ? {} : { gte: days.from }),
    ...(until === undefined ? {} : { lte: days.until }),
  };
}
