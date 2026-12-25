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
import { parseCreateCreditNote } from './purchase-credit-notes.dto';

export interface CreditNoteView {
  id: string;
  supplierId: string;
  supplierName: string;
  purchaseInvoiceId: string;
  invoiceNumber: string;
  creditNumber: string;
  issuedOn: Date;
  amount: string;
  reason: string;
  createdAt: Date;
}

const CREDIT_NOTE_FIELDS = {
  id: true,
  supplierId: true,
  purchaseInvoiceId: true,
  creditNumber: true,
  issuedOn: true,
  amount: true,
  reason: true,
  createdAt: true,
  supplier: { select: { name: true } },
  invoice: { select: { invoiceNumber: true } },
} as const;

type CreditNoteRow = {
  id: string;
  supplierId: string;
  purchaseInvoiceId: string;
  creditNumber: string;
  issuedOn: Date;
  amount: Prisma.Decimal;
  reason: string;
  createdAt: Date;
  supplier: { name: string };
  invoice: { invoiceNumber: string };
};

function toView(row: CreditNoteRow): CreditNoteView {
  return {
    id: row.id,
    supplierId: row.supplierId,
    supplierName: row.supplier.name,
    purchaseInvoiceId: row.purchaseInvoiceId,
    invoiceNumber: row.invoice.invoiceNumber,
    creditNumber: row.creditNumber,
    issuedOn: row.issuedOn,
    amount: row.amount.toFixed(2),
    reason: row.reason,
    createdAt: row.createdAt,
  };
}

/**
 * Credit notes: the record that corrects a supplier invoice.
 *
 * An invoice is never edited and never deleted, so a wrong one is corrected by another record, and this is it.
 * Recording one checks that the supplier belongs to the pharmacy and that the invoice belongs to that same
 * supplier, the same check the payment makes, and refuses a supplier credit number already recorded.
 */
@Injectable()
export class PurchaseCreditNotesService {
  constructor(
    private readonly tenantPrisma: TenantPrismaService,
    private readonly audit: AuditService,
  ) {}

  async list(tenantId: string, query: unknown): Promise<CreditNoteView[]> {
    const window = parseDateWindow(query);
    const raw = (typeof query === 'object' && query !== null ? query : {}) as Record<
      string,
      unknown
    >;
    const problems: string[] = [];
    const limit = parseLimit(raw.limit, 50, 200, problems);
    const supplierId = typeof raw.supplierId === 'string' ? raw.supplierId.trim() : '';
    const invoiceId = typeof raw.purchaseInvoiceId === 'string' ? raw.purchaseInvoiceId.trim() : '';
    if (problems.length > 0) {
      throw new BadRequestException(problems);
    }

    return this.tenantPrisma.run(tenantId, async (tx) => {
      // issued_on is a DATE column, so the window is compared as whole Cairo days.
      const issuedOn: Prisma.DateTimeFilter = {};
      if (window.from) {
        issuedOn.gte = new Date(`${localDateText(window.from, DISPLAY_TIME_ZONE)}T00:00:00.000Z`);
      }
      if (window.until) {
        const lastMoment = new Date(window.until.getTime() - 1);
        issuedOn.lte = new Date(`${localDateText(lastMoment, DISPLAY_TIME_ZONE)}T00:00:00.000Z`);
      }

      const rows = await tx.purchaseCreditNote.findMany({
        where: {
          tenantId,
          ...(supplierId === '' ? {} : { supplierId }),
          ...(invoiceId === '' ? {} : { purchaseInvoiceId: invoiceId }),
          ...(window.from || window.until ? { issuedOn } : {}),
        },
        orderBy: [{ issuedOn: 'desc' }, { createdAt: 'desc' }],
        take: limit,
        select: CREDIT_NOTE_FIELDS,
      });

      return rows.map(toView);
    });
  }

  async get(tenantId: string, creditNoteId: string): Promise<CreditNoteView> {
    return this.tenantPrisma.run(tenantId, async (tx) => {
      const row = await tx.purchaseCreditNote.findFirst({
        where: { id: creditNoteId, tenantId },
        select: CREDIT_NOTE_FIELDS,
      });
      if (!row) {
        throw new NotFoundException('Credit note not found');
      }
      return toView(row);
    });
  }

  async create(tenantId: string, actorUserId: string, body: unknown): Promise<CreditNoteView> {
    const input = parseCreateCreditNote(body);

    return this.tenantPrisma.run(tenantId, async (tx) => {
      const supplier = await tx.supplier.findFirst({
        where: { id: input.supplierId, tenantId },
        select: { id: true, name: true },
      });
      if (!supplier) {
        throw new NotFoundException('Supplier not found');
      }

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

      const alreadyCredited = await tx.purchaseCreditNote.aggregate({
        where: { tenantId, purchaseInvoiceId: invoice.id },
        _sum: { amount: true },
      });
      const credited = alreadyCredited._sum.amount ?? new Prisma.Decimal(0);
      const amount = new Prisma.Decimal(input.amount);
      const remaining = invoice.total.minus(credited);
      if (amount.greaterThan(remaining)) {
        throw new ConflictException(
          `A credit of ${amount.toFixed(2)} is larger than the ${remaining.toFixed(2)} left on invoice ${invoice.invoiceNumber}`,
        );
      }

      let row: CreditNoteRow;
      try {
        row = await tx.purchaseCreditNote.create({
          data: {
            tenantId,
            supplierId: supplier.id,
            purchaseInvoiceId: invoice.id,
            creditNumber: input.creditNumber,
            issuedOn: input.issuedOn,
            amount,
            reason: input.reason,
            createdBy: actorUserId,
          },
          select: CREDIT_NOTE_FIELDS,
        });
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
          throw new ConflictException(
            `${supplier.name} already has a credit note numbered ${input.creditNumber}`,
          );
        }
        throw error;
      }

      await this.audit.record(
        {
          tenantId,
          actorUserId,
          action: 'purchase_credit_note.created',
          entityType: 'purchase_credit_note',
          entityId: row.id,
          metadata: {
            supplierName: supplier.name,
            invoiceNumber: invoice.invoiceNumber,
            creditNumber: input.creditNumber,
            amount: amount.toFixed(2),
            reason: input.reason,
          },
        },
        tx,
      );

      return toView(row);
    });
  }
}
