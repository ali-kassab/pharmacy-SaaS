import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { DISPLAY_TIME_ZONE } from '../common/date-window';
import { localDateText } from '../common/zoned-time';
import { TenantPrismaService } from '../tenant/tenant-prisma.service';
import {
  parseCreatePriceQuote,
  parseListPriceQuotesQuery,
  parseUpdatePriceQuote,
} from './price-quotes.dto';

export interface PriceQuoteView {
  id: string;
  supplierId: string;
  supplierName: string;
  productId: string;
  productName: string;
  unitCost: string;
  quotedOn: Date;
  validUntil: Date | null;
  note: string | null;
  createdAt: Date;
}

export interface BestPriceView {
  productId: string;
  productName: string;
  supplierId: string;
  supplierName: string;
  unitCost: string;
  quotedOn: Date;
  validUntil: Date | null;
  /** How many suppliers have a current quote for this product, which says how thin the choice is. */
  supplierCount: number;
}

const PRICE_QUOTE_FIELDS = {
  id: true,
  supplierId: true,
  productId: true,
  unitCost: true,
  quotedOn: true,
  validUntil: true,
  note: true,
  createdAt: true,
  supplier: { select: { name: true } },
  product: { select: { name: true } },
} as const;

type PriceQuoteRow = {
  id: string;
  supplierId: string;
  productId: string;
  unitCost: Prisma.Decimal;
  quotedOn: Date;
  validUntil: Date | null;
  note: string | null;
  createdAt: Date;
  supplier: { name: string };
  product: { name: string };
};

function toView(row: PriceQuoteRow): PriceQuoteView {
  return {
    id: row.id,
    supplierId: row.supplierId,
    supplierName: row.supplier.name,
    productId: row.productId,
    productName: row.product.name,
    unitCost: row.unitCost.toFixed(4),
    quotedOn: row.quotedOn,
    validUntil: row.validUntil,
    note: row.note,
    createdAt: row.createdAt,
  };
}

/**
 * What suppliers want for what the pharmacy buys.
 *
 * This is section 8's price comparison: list the quotes for one product and the cheapest supplier is the
 * first row. A quote commits nothing, so unlike a purchase order it can be corrected and removed; the audit
 * log still records that it happened, because a price that quietly changed is worth being able to see.
 */
@Injectable()
export class PriceQuotesService {
  constructor(
    private readonly tenantPrisma: TenantPrismaService,
    private readonly audit: AuditService,
  ) {}

  async list(tenantId: string, query: unknown): Promise<PriceQuoteView[]> {
    const { supplierId, productId, limit } = parseListPriceQuotesQuery(query);

    return this.tenantPrisma.run(tenantId, (tx) =>
      tx.supplierPriceQuote
        .findMany({
          where: {
            tenantId,
            ...(supplierId === undefined ? {} : { supplierId }),
            ...(productId === undefined ? {} : { productId }),
          },
          // Cheapest first is the comparison; the newer quote of the same price comes first.
          orderBy: [{ unitCost: 'asc' }, { quotedOn: 'desc' }],
          take: limit,
          select: PRICE_QUOTE_FIELDS,
        })
        .then((rows) => rows.map(toView)),
    );
  }

  /**
   * The best current price for every product that has one, which is the buying list a pharmacy works from.
   *
   * "Current" means the quote has not expired: no validity date, or one that has not passed. The day is read
   * in the display timezone, so a quote valid until today is still good for the rest of the Cairo day. Among
   * the current quotes for one product the cheapest wins, and the more recent one wins a tie.
   */
  async best(tenantId: string): Promise<BestPriceView[]> {
    const today = localDateText(new Date(), DISPLAY_TIME_ZONE);

    return this.tenantPrisma.run(tenantId, async (tx) => {
      const quotes = await tx.supplierPriceQuote.findMany({
        where: {
          tenantId,
          OR: [{ validUntil: null }, { validUntil: { gte: new Date(`${today}T00:00:00.000Z`) } }],
        },
        orderBy: [{ unitCost: 'asc' }, { quotedOn: 'desc' }],
        select: PRICE_QUOTE_FIELDS,
      });

      const best = new Map<string, { view: BestPriceView; suppliers: Set<string> }>();
      for (const row of quotes) {
        const existing = best.get(row.productId);
        if (!existing) {
          best.set(row.productId, {
            view: {
              productId: row.productId,
              productName: row.product.name,
              supplierId: row.supplierId,
              supplierName: row.supplier.name,
              unitCost: row.unitCost.toFixed(4),
              quotedOn: row.quotedOn,
              validUntil: row.validUntil,
              supplierCount: 1,
            },
            suppliers: new Set([row.supplierId]),
          });
          continue;
        }
        existing.suppliers.add(row.supplierId);
        existing.view.supplierCount = existing.suppliers.size;
      }

      return [...best.values()]
        .map((entry) => entry.view)
        .sort((left, right) => left.productName.localeCompare(right.productName));
    });
  }

  async create(tenantId: string, actorUserId: string, body: unknown): Promise<PriceQuoteView> {
    const input = parseCreatePriceQuote(body);

    return this.tenantPrisma.run(tenantId, async (tx) => {
      const supplier = await tx.supplier.findFirst({
        where: { id: input.supplierId, tenantId },
        select: { id: true, name: true },
      });
      if (!supplier) {
        throw new NotFoundException('Supplier not found');
      }

      const product = await tx.product.findFirst({
        where: { id: input.productId, tenantId },
        select: { id: true, name: true },
      });
      if (!product) {
        throw new NotFoundException('Product not found in this pharmacy');
      }

      let row: PriceQuoteRow;
      try {
        row = await tx.supplierPriceQuote.create({
          data: {
            tenantId,
            supplierId: supplier.id,
            productId: product.id,
            unitCost: new Prisma.Decimal(input.unitCost),
            quotedOn: input.quotedOn,
            validUntil: input.validUntil ?? null,
            note: input.note ?? null,
          },
          select: PRICE_QUOTE_FIELDS,
        });
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
          throw new ConflictException(
            `${supplier.name} already quoted ${product.name} on that day; correct that quote instead`,
          );
        }
        throw error;
      }

      await this.audit.record(
        {
          tenantId,
          actorUserId,
          action: 'supplier_price_quote.created',
          entityType: 'supplier_price_quote',
          entityId: row.id,
          metadata: {
            supplierName: supplier.name,
            productName: product.name,
            unitCost: row.unitCost.toFixed(4),
          },
        },
        tx,
      );

      return toView(row);
    });
  }

  async update(
    tenantId: string,
    actorUserId: string,
    quoteId: string,
    body: unknown,
  ): Promise<PriceQuoteView> {
    const input = parseUpdatePriceQuote(body);

    return this.tenantPrisma.run(tenantId, async (tx) => {
      const existing = await tx.supplierPriceQuote.findFirst({
        where: { id: quoteId, tenantId },
        select: { ...PRICE_QUOTE_FIELDS, unitCost: true, validUntil: true, note: true },
      });
      if (!existing) {
        throw new NotFoundException('Price quote not found');
      }

      const row = await tx.supplierPriceQuote.update({
        where: { id: quoteId },
        data: {
          ...(input.unitCost === undefined ? {} : { unitCost: new Prisma.Decimal(input.unitCost) }),
          ...(input.validUntil === undefined ? {} : { validUntil: input.validUntil }),
          ...(input.note === undefined ? {} : { note: input.note }),
        },
        select: PRICE_QUOTE_FIELDS,
      });

      // Which fields changed, never their values in the log; the row itself holds the new price.
      const changes = (['unitCost', 'validUntil', 'note'] as const).filter((field) => {
        if (field === 'unitCost') {
          return existing.unitCost.toFixed(4) !== row.unitCost.toFixed(4);
        }
        return existing[field]?.toString() !== row[field]?.toString();
      });

      await this.audit.record(
        {
          tenantId,
          actorUserId,
          action: 'supplier_price_quote.updated',
          entityType: 'supplier_price_quote',
          entityId: row.id,
          metadata: { changed: changes },
        },
        tx,
      );

      return toView(row);
    });
  }

  async remove(tenantId: string, actorUserId: string, quoteId: string): Promise<{ id: string }> {
    return this.tenantPrisma.run(tenantId, async (tx) => {
      const existing = await tx.supplierPriceQuote.findFirst({
        where: { id: quoteId, tenantId },
        select: { id: true, unitCost: true, supplier: { select: { name: true } } },
      });
      if (!existing) {
        throw new NotFoundException('Price quote not found');
      }

      await tx.supplierPriceQuote.delete({ where: { id: quoteId } });

      await this.audit.record(
        {
          tenantId,
          actorUserId,
          action: 'supplier_price_quote.removed',
          entityType: 'supplier_price_quote',
          entityId: quoteId,
          // The removed price is recorded because nothing else will be left of it.
          metadata: {
            supplierName: existing.supplier.name,
            unitCost: existing.unitCost.toFixed(4),
          },
        },
        tx,
      );

      return { id: quoteId };
    });
  }
}
