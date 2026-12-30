import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { TenantContext } from '../tenant/tenant-context';
import { TenantPrismaService } from '../tenant/tenant-prisma.service';
import { parseCreateCredit } from './customer-credits.dto';
import { parseCreateCustomer, parseUpdateCustomer } from './customers.dto';

export interface CreditNoteView {
  id: string;
  branchId: string;
  amount: string;
  reason: string;
  createdAt: Date;
}

export interface CustomerCreditsView {
  customerId: string;
  /** What the customer holds: the sum of their notes, because a note is never edited. */
  balance: string;
  notes: CreditNoteView[];
}

export interface CustomerView {
  id: string;
  name: string;
  phone: string;
  email: string | null;
  note: string | null;
  createdAt: Date;
  updatedAt: Date;
}

const CUSTOMER_FIELDS = {
  id: true,
  name: true,
  phone: true,
  email: true,
  note: true,
  createdAt: true,
  updatedAt: true,
} as const;

/**
 * Customers of one pharmacy.
 *
 * A customer belongs to one business and is never shared, which is the default recorded in
 * docs/data-model.md. The phone is the identity the counter uses, so a second customer with the same
 * number in the same pharmacy is a conflict rather than a duplicate row, while the same number in
 * another pharmacy is that pharmacy's business.
 */
@Injectable()
export class CustomersService {
  constructor(
    private readonly tenantPrisma: TenantPrismaService,
    private readonly audit: AuditService,
  ) {}

  async list(tenantId: string): Promise<CustomerView[]> {
    return this.tenantPrisma.run(tenantId, (tx) =>
      tx.customer.findMany({
        where: { tenantId },
        orderBy: [{ name: 'asc' }, { createdAt: 'asc' }],
        select: CUSTOMER_FIELDS,
      }),
    );
  }

  async get(tenantId: string, customerId: string): Promise<CustomerView> {
    const row = await this.tenantPrisma.run(tenantId, (tx) =>
      tx.customer.findFirst({ where: { id: customerId, tenantId }, select: CUSTOMER_FIELDS }),
    );

    if (!row) {
      throw new NotFoundException('Customer not found');
    }

    return row;
  }

  async create(context: TenantContext, body: unknown): Promise<CustomerView> {
    const input = parseCreateCustomer(body);

    return this.tenantPrisma.run(context.tenantId, async (tx) => {
      let row: CustomerView;
      try {
        row = await tx.customer.create({
          data: {
            tenantId: context.tenantId,
            name: input.name,
            phone: input.phone,
            email: input.email ?? null,
            note: input.note ?? null,
          },
          select: CUSTOMER_FIELDS,
        });
      } catch (error) {
        throw this.translateConflict(error, input.phone);
      }

      await this.audit.record(
        {
          tenantId: context.tenantId,
          actorUserId: context.userId,
          action: 'customer.created',
          entityType: 'customer',
          entityId: row.id,
          // The phone and the email are personal data, so the audit line records that a customer was
          // created and who created it, not what their contact details are.
          metadata: { name: row.name },
        },
        tx,
      );

      return row;
    });
  }

  async update(context: TenantContext, customerId: string, body: unknown): Promise<CustomerView> {
    const input = parseUpdateCustomer(body);

    return this.tenantPrisma.run(context.tenantId, async (tx) => {
      const existing = await tx.customer.findFirst({
        where: { id: customerId, tenantId: context.tenantId },
        select: CUSTOMER_FIELDS,
      });

      if (!existing) {
        throw new NotFoundException('Customer not found');
      }

      let row: CustomerView;
      try {
        row = await tx.customer.update({
          where: { id: customerId },
          data: {
            ...(input.name === undefined ? {} : { name: input.name }),
            ...(input.phone === undefined ? {} : { phone: input.phone }),
            ...(input.email === undefined ? {} : { email: input.email }),
            ...(input.note === undefined ? {} : { note: input.note }),
          },
          select: CUSTOMER_FIELDS,
        });
      } catch (error) {
        throw this.translateConflict(error, input.phone ?? existing.phone);
      }

      // Which fields changed, never their values: the audit log is not a second copy of the CRM.
      const changes = (['name', 'phone', 'email', 'note'] as const).filter(
        (field) => existing[field] !== row[field],
      );

      await this.audit.record(
        {
          tenantId: context.tenantId,
          actorUserId: context.userId,
          action: 'customer.updated',
          entityType: 'customer',
          entityId: row.id,
          metadata: { changed: changes },
        },
        tx,
      );

      return row;
    });
  }

  /**
   * Gives a customer store credit, which is what a return becomes when its sale cannot be found.
   *
   * No stock moves: without the sale there is no way to know the box came off this shelf, and guessing would put a
   * stranger's medicine into the pharmacy's stock. The note records the branch, the amount, the reason and who gave it.
   */
  async addCredit(
    tenantId: string,
    actorUserId: string,
    customerId: string,
    body: unknown,
  ): Promise<CustomerCreditsView> {
    const input = parseCreateCredit(body);

    return this.tenantPrisma.run(tenantId, async (tx) => {
      const customer = await tx.customer.findFirst({
        where: { id: customerId, tenantId },
        select: { id: true, name: true },
      });
      if (!customer) {
        throw new NotFoundException('Customer not found');
      }

      const branch = await tx.branch.findFirst({
        where: { id: input.branchId, tenantId },
        select: { id: true },
      });
      if (!branch) {
        throw new NotFoundException('Branch not found');
      }

      await tx.customerCredit.create({
        data: {
          tenantId,
          branchId: branch.id,
          customerId: customer.id,
          amount: new Prisma.Decimal(input.amount),
          reason: input.reason,
          createdBy: actorUserId,
        },
      });

      await this.audit.record(
        {
          tenantId,
          actorUserId,
          branchId: branch.id,
          action: 'customer.credited',
          entityType: 'customer',
          entityId: customer.id,
          metadata: { amount: new Prisma.Decimal(input.amount).toFixed(2), reason: input.reason },
        },
        tx,
      );

      return this.readCredits(tx, tenantId, customer.id);
    });
  }

  /** A customer's credit notes and what they add up to. */
  async credits(tenantId: string, customerId: string): Promise<CustomerCreditsView> {
    return this.tenantPrisma.run(tenantId, async (tx) => {
      const customer = await tx.customer.findFirst({
        where: { id: customerId, tenantId },
        select: { id: true },
      });
      if (!customer) {
        throw new NotFoundException('Customer not found');
      }
      return this.readCredits(tx, tenantId, customer.id);
    });
  }

  private async readCredits(
    tx: Prisma.TransactionClient,
    tenantId: string,
    customerId: string,
  ): Promise<CustomerCreditsView> {
    const rows = await tx.customerCredit.findMany({
      where: { tenantId, customerId },
      orderBy: { createdAt: 'desc' },
      select: { id: true, branchId: true, amount: true, reason: true, createdAt: true },
    });

    const balance = rows.reduce((sum, row) => sum.plus(row.amount), new Prisma.Decimal(0));

    return {
      customerId,
      balance: balance.toFixed(2),
      notes: rows.map((row) => ({
        id: row.id,
        branchId: row.branchId,
        amount: row.amount.toFixed(2),
        reason: row.reason,
        createdAt: row.createdAt,
      })),
    };
  }

  private translateConflict(error: unknown, phone: string): unknown {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      return new ConflictException(`A customer with phone ${phone} already exists`);
    }
    return error;
  }
}
