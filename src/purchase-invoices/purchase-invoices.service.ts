import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { DISPLAY_TIME_ZONE, parseDateWindow, parseLimit } from '../common/date-window';
import { localDateText } from '../common/zoned-time';
import { TenantPrismaService } from '../tenant/tenant-prisma.service';
import { parseCreatePurchaseInvoice } from './purchase-invoices.dto';

export interface PurchaseInvoiceLineView {
  productId: string;
  productName: string;
  quantity: string;
  unitCost: string;
  lineTotal: string;
}

export interface PurchaseInvoiceView {
  id: string;
  branchId: string;
  branchName: string;
  supplierId: string;
  supplierName: string;
  purchaseOrderId: string | null;
  invoiceNumber: string;
  invoiceDate: Date;
  dueDate: Date | null;
  subtotal: string;
  discountTotal: string;
  taxTotal: string;
  total: string;
  /** What has been paid against this invoice, from the payments recorded so far. */
  paidTotal: string;
  /** What has been credited against this invoice by credit notes. */
  creditedTotal: string;
  /** What is still owed: the total minus what was paid and credited, never below zero. */
  outstanding: string;
  note: string | null;
  createdAt: Date;
  lines: PurchaseInvoiceLineView[];
}

export interface PurchaseInvoiceSummaryView {
  id: string;
  supplierId: string;
  supplierName: string;
  branchId: string;
  invoiceNumber: string;
  invoiceDate: Date;
  dueDate: Date | null;
  total: string;
  lineCount: number;
}

/** Money is rounded to the cent with half-up, the convention a pharmacy's books use. */
const MONEY = Prisma.Decimal.ROUND_HALF_UP;

function toMoney(value: Prisma.Decimal): Prisma.Decimal {
  return value.toDecimalPlaces(2, MONEY);
}

const INVOICE_FIELDS = {
  id: true,
  branchId: true,
  supplierId: true,
  purchaseOrderId: true,
  invoiceNumber: true,
  invoiceDate: true,
  dueDate: true,
  subtotal: true,
  discountTotal: true,
  taxTotal: true,
  total: true,
  note: true,
  createdAt: true,
  branch: { select: { name: true } },
  supplier: { select: { name: true } },
} as const;

type InvoiceRow = {
  id: string;
  branchId: string;
  supplierId: string;
  purchaseOrderId: string | null;
  invoiceNumber: string;
  invoiceDate: Date;
  dueDate: Date | null;
  subtotal: Prisma.Decimal;
  discountTotal: Prisma.Decimal;
  taxTotal: Prisma.Decimal;
  total: Prisma.Decimal;
  note: string | null;
  createdAt: Date;
  branch: { name: string };
  supplier: { name: string };
};

function toView(
  row: InvoiceRow,
  lines: PurchaseInvoiceLineView[],
  paidTotal: Prisma.Decimal,
  creditedTotal: Prisma.Decimal,
): PurchaseInvoiceView {
  return {
    id: row.id,
    branchId: row.branchId,
    branchName: row.branch.name,
    supplierId: row.supplierId,
    supplierName: row.supplier.name,
    purchaseOrderId: row.purchaseOrderId,
    invoiceNumber: row.invoiceNumber,
    invoiceDate: row.invoiceDate,
    dueDate: row.dueDate,
    subtotal: row.subtotal.toFixed(2),
    discountTotal: row.discountTotal.toFixed(2),
    taxTotal: row.taxTotal.toFixed(2),
    total: row.total.toFixed(2),
    paidTotal: paidTotal.toFixed(2),
    creditedTotal: creditedTotal.toFixed(2),
    outstanding: toMoney(
      Prisma.Decimal.max(row.total.minus(paidTotal).minus(creditedTotal), new Prisma.Decimal(0)),
    ).toFixed(2),
    note: row.note,
    createdAt: row.createdAt,
    lines,
  };
}

/**
 * The supplier's invoices: what the pharmacy owes, as opposed to what it ordered.
 *
 * Recording one checks that the branch, the supplier, the order and every product belong to the pharmacy, and
 * computes the money from the lines rather than trusting a total in the body. The supplier's number is unique
 * inside the pharmacy for that supplier, so a paper invoice cannot be entered twice.
 *
 * Stock does not move here. Receiving writes the batches and the movements; this records the money.
 */
@Injectable()
export class PurchaseInvoicesService {
  constructor(
    private readonly tenantPrisma: TenantPrismaService,
    private readonly audit: AuditService,
  ) {}

  async list(tenantId: string, query: unknown): Promise<PurchaseInvoiceSummaryView[]> {
    const window = parseDateWindow(query);
    const raw = (typeof query === 'object' && query !== null ? query : {}) as Record<
      string,
      unknown
    >;
    const problems: string[] = [];
    const limit = parseLimit(raw.limit, 50, 200, problems);
    const supplierId = typeof raw.supplierId === 'string' ? raw.supplierId.trim() : '';
    if (supplierId !== '' && !/^[0-9a-fA-F-]{36}$/.test(supplierId)) {
      problems.push('supplierId must be a UUID');
    }
    if (problems.length > 0) {
      throw new BadRequestException(problems);
    }

    return this.tenantPrisma.run(tenantId, async (tx) => {
      // invoice_date is a DATE column, so the window has to be expressed as whole days rather than as the
      // instants the shared parser returns: comparing a date with a timestamp truncates the timestamp, which
      // would silently shift a Cairo day by one at the boundary.
      const invoiceDate: Prisma.DateTimeFilter = {};
      if (window.from) {
        invoiceDate.gte = new Date(
          `${localDateText(window.from, DISPLAY_TIME_ZONE)}T00:00:00.000Z`,
        );
      }
      if (window.until) {
        const lastMoment = new Date(window.until.getTime() - 1);
        invoiceDate.lte = new Date(`${localDateText(lastMoment, DISPLAY_TIME_ZONE)}T00:00:00.000Z`);
      }

      const rows = await tx.purchaseInvoice.findMany({
        where: {
          tenantId,
          ...(supplierId === '' ? {} : { supplierId }),
          ...(window.from || window.until ? { invoiceDate } : {}),
        },
        orderBy: { invoiceDate: 'desc' },
        take: limit,
        select: {
          id: true,
          supplierId: true,
          branchId: true,
          invoiceNumber: true,
          invoiceDate: true,
          dueDate: true,
          total: true,
          supplier: { select: { name: true } },
          _count: { select: { lines: true } },
        },
      });

      return rows.map((row) => ({
        id: row.id,
        supplierId: row.supplierId,
        supplierName: row.supplier.name,
        branchId: row.branchId,
        invoiceNumber: row.invoiceNumber,
        invoiceDate: row.invoiceDate,
        dueDate: row.dueDate,
        total: row.total.toFixed(2),
        lineCount: row._count.lines,
      }));
    });
  }

  async get(tenantId: string, invoiceId: string): Promise<PurchaseInvoiceView> {
    return this.tenantPrisma.run(tenantId, (tx) => this.loadInvoice(tx, tenantId, invoiceId));
  }

  async create(tenantId: string, actorUserId: string, body: unknown): Promise<PurchaseInvoiceView> {
    const input = parseCreatePurchaseInvoice(body);

    return this.tenantPrisma.run(tenantId, async (tx) => {
      const branch = await tx.branch.findFirst({
        where: { id: input.branchId, tenantId },
        select: { id: true },
      });
      if (!branch) {
        throw new NotFoundException('Branch not found');
      }

      const supplier = await tx.supplier.findFirst({
        where: { id: input.supplierId, tenantId },
        select: { id: true, name: true },
      });
      if (!supplier) {
        throw new NotFoundException('Supplier not found');
      }

      if (input.purchaseOrderId !== undefined) {
        const order = await tx.purchaseOrder.findFirst({
          where: { id: input.purchaseOrderId, tenantId },
          select: { id: true, supplierId: true },
        });
        if (!order) {
          throw new NotFoundException('Purchase order not found');
        }
        if (order.supplierId !== supplier.id) {
          throw new ConflictException('The purchase order belongs to another supplier');
        }
      }

      const products = await tx.product.findMany({
        where: { tenantId, id: { in: input.lines.map((line) => line.productId) } },
        select: { id: true, name: true },
      });
      const byId = new Map(products.map((product) => [product.id, product]));

      const priced = input.lines.map((line) => {
        const product = byId.get(line.productId);
        if (!product) {
          throw new NotFoundException('Product not found in this pharmacy');
        }
        const quantity = new Prisma.Decimal(line.quantity);
        const unitCost = new Prisma.Decimal(line.unitCost);
        return {
          productId: product.id,
          productName: product.name,
          quantity,
          unitCost,
          lineTotal: toMoney(quantity.mul(unitCost)),
        };
      });

      const subtotal = toMoney(
        priced.reduce((sum, line) => sum.plus(line.lineTotal), new Prisma.Decimal(0)),
      );
      const discountTotal = toMoney(new Prisma.Decimal(input.discountTotal ?? '0'));
      const taxTotal = toMoney(new Prisma.Decimal(input.taxTotal ?? '0'));
      if (discountTotal.greaterThan(subtotal)) {
        throw new ConflictException(
          `The discount of ${discountTotal.toFixed(2)} is larger than the subtotal of ${subtotal.toFixed(2)}`,
        );
      }
      const total = toMoney(subtotal.minus(discountTotal).plus(taxTotal));

      let invoice: { id: string; createdAt: Date };
      try {
        invoice = await tx.purchaseInvoice.create({
          data: {
            tenantId,
            branchId: input.branchId,
            supplierId: input.supplierId,
            purchaseOrderId: input.purchaseOrderId ?? null,
            invoiceNumber: input.invoiceNumber,
            invoiceDate: input.invoiceDate,
            dueDate: input.dueDate ?? null,
            subtotal,
            discountTotal,
            taxTotal,
            total,
            note: input.note ?? null,
            createdBy: actorUserId,
          },
          select: { id: true, createdAt: true },
        });
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
          throw new ConflictException(
            `${supplier.name} already has an invoice numbered ${input.invoiceNumber}`,
          );
        }
        throw error;
      }

      await tx.purchaseInvoiceLine.createMany({
        data: priced.map((line) => ({
          tenantId,
          purchaseInvoiceId: invoice.id,
          productId: line.productId,
          quantity: line.quantity,
          unitCost: line.unitCost,
          lineTotal: line.lineTotal,
        })),
      });

      await this.audit.record(
        {
          tenantId,
          actorUserId,
          branchId: input.branchId,
          action: 'purchase_invoice.created',
          entityType: 'purchase_invoice',
          entityId: invoice.id,
          metadata: {
            supplierName: supplier.name,
            invoiceNumber: input.invoiceNumber,
            total: total.toFixed(2),
            lineCount: priced.length,
          },
        },
        tx,
      );

      return this.loadInvoice(tx, tenantId, invoice.id);
    });
  }

  private async loadInvoice(
    tx: Prisma.TransactionClient,
    tenantId: string,
    invoiceId: string,
  ): Promise<PurchaseInvoiceView> {
    const invoice = await tx.purchaseInvoice.findFirst({
      where: { id: invoiceId, tenantId },
      select: {
        ...INVOICE_FIELDS,
        lines: {
          select: {
            productId: true,
            quantity: true,
            unitCost: true,
            lineTotal: true,
            product: { select: { name: true } },
          },
          orderBy: { product: { name: 'asc' } },
        },
      },
    });

    if (!invoice) {
      throw new NotFoundException('Purchase invoice not found');
    }

    // What was paid is read from the allocations, not from the payment's own invoice column: a payment is the
    // money moving and an allocation is what it settled, so only the allocation knows what this invoice received.
    const paid = await tx.supplierPaymentAllocation.aggregate({
      where: { tenantId, purchaseInvoiceId: invoiceId },
      _sum: { amount: true },
    });
    const paidTotal = paid._sum.amount ?? new Prisma.Decimal(0);

    const credited = await tx.purchaseCreditNote.aggregate({
      where: { tenantId, purchaseInvoiceId: invoiceId },
      _sum: { amount: true },
    });
    const creditedTotal = credited._sum.amount ?? new Prisma.Decimal(0);

    const lines = invoice.lines.map((line) => ({
      productId: line.productId,
      productName: line.product.name,
      quantity: line.quantity.toFixed(3),
      unitCost: line.unitCost.toFixed(4),
      lineTotal: line.lineTotal.toFixed(2),
    }));

    return toView(invoice, lines, paidTotal, creditedTotal);
  }
}
