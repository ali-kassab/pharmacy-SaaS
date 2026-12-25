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
import { parseCreatePaymentAllocation } from './supplier-payment-allocations.dto';
import { parseCreateSupplierPayment } from './supplier-payments.dto';

export interface SupplierPaymentView {
  id: string;
  supplierId: string;
  supplierName: string;
  purchaseInvoiceId: string | null;
  invoiceNumber: string | null;
  amount: string;
  paidOn: Date;
  method: string;
  reference: string | null;
  note: string | null;
  createdAt: Date;
  /** What this payment has settled so far, across every invoice it has been allocated to. */
  allocatedTotal: string;
  /** What is still unallocated. A payment waiting for its paperwork sits here, and that is a normal state. */
  unallocated: string;
}

export interface SupplierPaymentAllocationView {
  id: string;
  paymentId: string;
  purchaseInvoiceId: string;
  invoiceNumber: string;
  amount: string;
  createdAt: Date;
}

const PAYMENT_FIELDS = {
  id: true,
  supplierId: true,
  purchaseInvoiceId: true,
  amount: true,
  paidOn: true,
  method: true,
  reference: true,
  note: true,
  createdAt: true,
  supplier: { select: { name: true } },
  invoice: { select: { invoiceNumber: true } },
} as const;

const ALLOCATION_FIELDS = {
  id: true,
  paymentId: true,
  purchaseInvoiceId: true,
  amount: true,
  createdAt: true,
  invoice: { select: { invoiceNumber: true } },
} as const;

type AllocationRow = {
  id: string;
  paymentId: string;
  purchaseInvoiceId: string;
  amount: Prisma.Decimal;
  createdAt: Date;
  invoice: { invoiceNumber: string };
};

function toAllocationView(row: AllocationRow): SupplierPaymentAllocationView {
  return {
    id: row.id,
    paymentId: row.paymentId,
    purchaseInvoiceId: row.purchaseInvoiceId,
    invoiceNumber: row.invoice.invoiceNumber,
    amount: row.amount.toFixed(2),
    createdAt: row.createdAt,
  };
}

type PaymentRow = {
  id: string;
  supplierId: string;
  purchaseInvoiceId: string | null;
  amount: Prisma.Decimal;
  paidOn: Date;
  method: string;
  reference: string | null;
  note: string | null;
  createdAt: Date;
  supplier: { name: string };
  invoice: { invoiceNumber: string } | null;
};

function toView(row: PaymentRow, allocated: Prisma.Decimal): SupplierPaymentView {
  return {
    id: row.id,
    supplierId: row.supplierId,
    supplierName: row.supplier.name,
    purchaseInvoiceId: row.purchaseInvoiceId,
    invoiceNumber: row.invoice?.invoiceNumber ?? null,
    amount: row.amount.toFixed(2),
    paidOn: row.paidOn,
    method: row.method,
    reference: row.reference,
    note: row.note,
    createdAt: row.createdAt,
    allocatedTotal: allocated.toFixed(2),
    unallocated: Prisma.Decimal.max(row.amount.minus(allocated), new Prisma.Decimal(0)).toFixed(2),
  };
}

/** The allocation total per payment, for a page of payments, in one query rather than one per payment. */
async function allocatedByPayment(
  tx: Prisma.TransactionClient,
  tenantId: string,
  paymentIds: string[],
): Promise<Map<string, Prisma.Decimal>> {
  if (paymentIds.length === 0) {
    return new Map();
  }
  const grouped = await tx.supplierPaymentAllocation.groupBy({
    by: ['paymentId'],
    where: { tenantId, paymentId: { in: paymentIds } },
    _sum: { amount: true },
  });
  return new Map(grouped.map((row) => [row.paymentId, row._sum.amount ?? new Prisma.Decimal(0)]));
}

/**
 * Money paid to suppliers.
 *
 * Recording one checks that the supplier belongs to the pharmacy and, when the payment names an invoice, that the
 * invoice belongs to the pharmacy and to that same supplier. The second half is not enforced by the database: the
 * composite key there only knows the tenant, so a payment could otherwise settle another supplier's invoice inside
 * one pharmacy. That check lives here and is tested.
 */
@Injectable()
export class SupplierPaymentsService {
  constructor(
    private readonly tenantPrisma: TenantPrismaService,
    private readonly audit: AuditService,
  ) {}

  async list(tenantId: string, query: unknown): Promise<SupplierPaymentView[]> {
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
      // paid_on is a DATE column: the window is turned into whole days before comparing, because comparing a
      // date with an instant truncates the instant and shifts the boundary by a day.
      const paidOn: Prisma.DateTimeFilter = {};
      if (window.from) {
        paidOn.gte = new Date(`${localDateText(window.from, DISPLAY_TIME_ZONE)}T00:00:00.000Z`);
      }
      if (window.until) {
        const lastMoment = new Date(window.until.getTime() - 1);
        paidOn.lte = new Date(`${localDateText(lastMoment, DISPLAY_TIME_ZONE)}T00:00:00.000Z`);
      }

      const rows = await tx.supplierPayment.findMany({
        where: {
          tenantId,
          ...(supplierId === '' ? {} : { supplierId }),
          ...(window.from || window.until ? { paidOn } : {}),
        },
        orderBy: [{ paidOn: 'desc' }, { createdAt: 'desc' }],
        take: limit,
        select: PAYMENT_FIELDS,
      });

      const allocated = await allocatedByPayment(
        tx,
        tenantId,
        rows.map((row) => row.id),
      );

      return rows.map((row) => toView(row, allocated.get(row.id) ?? new Prisma.Decimal(0)));
    });
  }

  async get(tenantId: string, paymentId: string): Promise<SupplierPaymentView> {
    return this.tenantPrisma.run(tenantId, async (tx) => {
      const row = await tx.supplierPayment.findFirst({
        where: { id: paymentId, tenantId },
        select: PAYMENT_FIELDS,
      });
      if (!row) {
        throw new NotFoundException('Supplier payment not found');
      }
      const allocated = await tx.supplierPaymentAllocation.aggregate({
        where: { tenantId, paymentId },
        _sum: { amount: true },
      });
      return toView(row, allocated._sum.amount ?? new Prisma.Decimal(0));
    });
  }

  /** The invoices a payment settled, oldest allocation first. */
  async listAllocations(
    tenantId: string,
    paymentId: string,
  ): Promise<SupplierPaymentAllocationView[]> {
    return this.tenantPrisma.run(tenantId, async (tx) => {
      const payment = await tx.supplierPayment.findFirst({
        where: { id: paymentId, tenantId },
        select: { id: true },
      });
      if (!payment) {
        throw new NotFoundException('Supplier payment not found');
      }
      const rows = await tx.supplierPaymentAllocation.findMany({
        where: { tenantId, paymentId },
        orderBy: { createdAt: 'asc' },
        select: ALLOCATION_FIELDS,
      });
      return rows.map(toAllocationView);
    });
  }

  /**
   * What an invoice still owes: its total, less what has been allocated to it and what has been credited.
   *
   * The same subtraction the invoice view makes, read here so an allocation cannot overshoot it. Never below zero.
   */
  private async invoiceRemaining(
    tx: Prisma.TransactionClient,
    tenantId: string,
    invoiceId: string,
    total: Prisma.Decimal,
  ): Promise<Prisma.Decimal> {
    const allocated = await tx.supplierPaymentAllocation.aggregate({
      where: { tenantId, purchaseInvoiceId: invoiceId },
      _sum: { amount: true },
    });
    const credited = await tx.purchaseCreditNote.aggregate({
      where: { tenantId, purchaseInvoiceId: invoiceId },
      _sum: { amount: true },
    });
    const paidOrCredited = (allocated._sum.amount ?? new Prisma.Decimal(0)).plus(
      credited._sum.amount ?? new Prisma.Decimal(0),
    );
    return Prisma.Decimal.max(total.minus(paidOrCredited), new Prisma.Decimal(0));
  }

  /**
   * Settle an invoice with a payment.
   *
   * A payment may stay unallocated as long as the pharmacy likes, so this is a separate act from recording one.
   * The sum of a payment's allocations may never exceed the payment: the payment row is held for the length of
   * the transaction, so two allocations sent at once cannot both pass the check and overshoot.
   */
  async allocate(
    tenantId: string,
    actorUserId: string,
    paymentId: string,
    body: unknown,
  ): Promise<SupplierPaymentAllocationView> {
    const input = parseCreatePaymentAllocation(body);

    return this.tenantPrisma.run(tenantId, async (tx) => {
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM supplier_payment
        WHERE id = ${paymentId}::uuid AND tenant_id = ${tenantId}::uuid
        FOR UPDATE
      `;
      if (locked.length === 0) {
        throw new NotFoundException('Supplier payment not found');
      }

      // The invoice is held too: two allocations sent at once must not both pass the check below and settle the
      // same invoice twice.
      const lockedInvoice = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM purchase_invoice
        WHERE id = ${input.purchaseInvoiceId}::uuid AND tenant_id = ${tenantId}::uuid
        FOR UPDATE
      `;
      if (lockedInvoice.length === 0) {
        throw new NotFoundException('Purchase invoice not found');
      }

      const payment = await tx.supplierPayment.findFirst({
        where: { id: paymentId, tenantId },
        select: {
          id: true,
          supplierId: true,
          amount: true,
          supplier: { select: { name: true } },
        },
      });
      if (!payment) {
        throw new NotFoundException('Supplier payment not found');
      }

      const invoice = await tx.purchaseInvoice.findFirst({
        where: { id: input.purchaseInvoiceId, tenantId },
        select: { id: true, supplierId: true, invoiceNumber: true, total: true },
      });
      if (!invoice) {
        throw new NotFoundException('Purchase invoice not found');
      }
      if (invoice.supplierId !== payment.supplierId) {
        throw new ConflictException('The purchase invoice belongs to another supplier');
      }

      const already = await tx.supplierPaymentAllocation.aggregate({
        where: { tenantId, paymentId },
        _sum: { amount: true },
      });
      const allocated = already._sum.amount ?? new Prisma.Decimal(0);
      const amount = new Prisma.Decimal(input.amount);
      const remaining = payment.amount.minus(allocated);
      if (amount.greaterThan(remaining)) {
        throw new ConflictException(
          `A payment of ${payment.amount.toFixed(2)} has ${remaining.toFixed(2)} left to allocate`,
        );
      }

      // An allocation says this money settled this invoice, so it cannot settle more than the invoice still owes.
      // Anything above that is a credit on the supplier's account: it stays unallocated on the payment until it
      // is allocated to a later invoice, rather than making a settled invoice read as more than it was.
      const owed = await this.invoiceRemaining(tx, tenantId, invoice.id, invoice.total);
      if (amount.greaterThan(owed)) {
        throw new ConflictException(
          `An allocation of ${amount.toFixed(2)} is larger than the ${owed.toFixed(2)} still owed on invoice ${invoice.invoiceNumber}`,
        );
      }

      const row = await tx.supplierPaymentAllocation.create({
        data: {
          tenantId,
          paymentId,
          purchaseInvoiceId: invoice.id,
          amount,
          createdBy: actorUserId,
        },
        select: ALLOCATION_FIELDS,
      });

      await this.audit.record(
        {
          tenantId,
          actorUserId,
          action: 'supplier_payment.allocated',
          entityType: 'supplier_payment',
          entityId: paymentId,
          metadata: {
            supplierName: payment.supplier.name,
            invoiceNumber: invoice.invoiceNumber,
            amount: amount.toFixed(2),
            paymentAmount: payment.amount.toFixed(2),
          },
        },
        tx,
      );

      return toAllocationView(row);
    });
  }

  async create(tenantId: string, actorUserId: string, body: unknown): Promise<SupplierPaymentView> {
    const input = parseCreateSupplierPayment(body);

    return this.tenantPrisma.run(tenantId, async (tx) => {
      const supplier = await tx.supplier.findFirst({
        where: { id: input.supplierId, tenantId },
        select: { id: true, name: true },
      });
      if (!supplier) {
        throw new NotFoundException('Supplier not found');
      }

      let invoiceNumber: string | null = null;
      let invoiceOwes: Prisma.Decimal | null = null;
      if (input.purchaseInvoiceId !== undefined) {
        const invoice = await tx.purchaseInvoice.findFirst({
          where: { id: input.purchaseInvoiceId, tenantId },
          select: { id: true, supplierId: true, invoiceNumber: true, total: true },
        });
        if (!invoice) {
          throw new NotFoundException('Purchase invoice not found');
        }
        if (invoice.supplierId !== supplier.id) {
          throw new ConflictException('The purchase invoice belongs to another supplier');
        }
        invoiceNumber = invoice.invoiceNumber;
        invoiceOwes = await this.invoiceRemaining(tx, tenantId, invoice.id, invoice.total);
      }

      const row = await tx.supplierPayment.create({
        data: {
          tenantId,
          supplierId: supplier.id,
          purchaseInvoiceId: input.purchaseInvoiceId ?? null,
          amount: new Prisma.Decimal(input.amount),
          paidOn: input.paidOn,
          method: input.method,
          reference: input.reference ?? null,
          note: input.note ?? null,
          createdBy: actorUserId,
        },
        select: PAYMENT_FIELDS,
      });

      // A payment that names its invoice settles it in the same breath: that is the one-invoice case, still the
      // common one, and it is an allocation like any other so the invoice view has a single source to read. Only
      // what the invoice still owes is allocated; anything above it stays unallocated on the payment, which is
      // where a prepayment or an overpayment lives until a later invoice takes it.
      let allocated = new Prisma.Decimal(0);
      if (input.purchaseInvoiceId !== undefined && invoiceOwes !== null) {
        const settles = Prisma.Decimal.min(row.amount, invoiceOwes);
        if (settles.greaterThan(new Prisma.Decimal(0))) {
          await tx.supplierPaymentAllocation.create({
            data: {
              tenantId,
              paymentId: row.id,
              purchaseInvoiceId: input.purchaseInvoiceId,
              amount: settles,
              createdBy: actorUserId,
            },
          });
          allocated = settles;
        }
      }

      await this.audit.record(
        {
          tenantId,
          actorUserId,
          action: 'supplier_payment.created',
          entityType: 'supplier_payment',
          entityId: row.id,
          metadata: {
            supplierName: supplier.name,
            amount: row.amount.toFixed(2),
            invoiceNumber,
            method: input.method,
          },
        },
        tx,
      );

      return toView(row, allocated);
    });
  }
}
