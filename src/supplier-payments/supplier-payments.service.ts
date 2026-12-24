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

function toView(row: PaymentRow): SupplierPaymentView {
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
  };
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

      return rows.map(toView);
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
      return toView(row);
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
      if (input.purchaseInvoiceId !== undefined) {
        const invoice = await tx.purchaseInvoice.findFirst({
          where: { id: input.purchaseInvoiceId, tenantId },
          select: { id: true, supplierId: true, invoiceNumber: true },
        });
        if (!invoice) {
          throw new NotFoundException('Purchase invoice not found');
        }
        if (invoice.supplierId !== supplier.id) {
          throw new ConflictException('The purchase invoice belongs to another supplier');
        }
        invoiceNumber = invoice.invoiceNumber;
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

      return toView(row);
    });
  }
}
