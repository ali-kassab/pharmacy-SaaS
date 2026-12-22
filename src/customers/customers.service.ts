import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { TenantContext } from '../tenant/tenant-context';
import { TenantPrismaService } from '../tenant/tenant-prisma.service';
import { parseCreateCustomer, parseUpdateCustomer } from './customers.dto';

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

  private translateConflict(error: unknown, phone: string): unknown {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      return new ConflictException(`A customer with phone ${phone} already exists`);
    }
    return error;
  }
}
