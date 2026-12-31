import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { TenantContext } from '../tenant/tenant-context';
import { TenantPrismaService } from '../tenant/tenant-prisma.service';
import { parseAssignStaff } from './staff.dto';

export interface StaffView {
  userId: string;
  fullName: string;
  email: string;
  /** The membership status: an invited member can be assigned before they accept, and the list says so. */
  membershipStatus: string;
  /** The roles this member holds in the pharmacy, by name. Empty until roles are given to them. */
  roles: string[];
}

const MEMBER_SELECT = {
  id: true,
  status: true,
  user: { select: { id: true, fullName: true, email: true } },
  roles: { select: { role: { select: { name: true } } } },
} as const;

type MemberRow = Prisma.MembershipGetPayload<{ select: typeof MEMBER_SELECT }>;

/**
 * Who works at a branch.
 *
 * A membership is the person's place in the pharmacy, and a branch assignment is the branch they work at, so one
 * member can work at two branches without holding two memberships. Roles live on the membership, not on the
 * assignment: a person is a pharmacist in this pharmacy, and the branch is where they stand.
 *
 * Nothing here enforces a permission. Section 4 leaves authentication and authorization to the owner, so this module
 * records who works where and which roles they hold, and a later security implementation reads it.
 */
@Injectable()
export class StaffService {
  constructor(
    private readonly tenantPrisma: TenantPrismaService,
    private readonly audit: AuditService,
  ) {}

  async list(tenantId: string, branchId: string): Promise<StaffView[]> {
    return this.tenantPrisma.run(tenantId, async (tx) => {
      await this.assertBranch(tx, tenantId, branchId);

      const rows = await tx.membershipBranch.findMany({
        where: { tenantId, branchId },
        select: { membership: { select: MEMBER_SELECT } },
      });

      return rows
        .map((row) => this.view(row.membership))
        .sort(
          (left, right) =>
            left.fullName.localeCompare(right.fullName) || left.email.localeCompare(right.email),
        );
    });
  }

  /**
   * Puts one member of the pharmacy on one branch. Assigning the same person to the same branch twice is the same
   * fact written twice, so it is accepted and changes nothing.
   */
  async assign(context: TenantContext, branchId: string, body: unknown): Promise<StaffView> {
    const { userId } = parseAssignStaff(body);
    const { tenantId } = context;

    return this.tenantPrisma.run(tenantId, async (tx) => {
      await this.assertBranch(tx, tenantId, branchId);

      const membership = await tx.membership.findUnique({
        where: { tenantId_userId: { tenantId, userId } },
        select: MEMBER_SELECT,
      });
      if (!membership) {
        // A user who belongs to another pharmacy is indistinguishable from one who does not exist, which is
        // deliberate: a different answer would confirm that the id belongs to somebody else.
        throw new NotFoundException(`User ${userId} is not a member of this pharmacy`);
      }

      const existing = await tx.membershipBranch.findUnique({
        where: { membershipId_branchId: { membershipId: membership.id, branchId } },
        select: { membershipId: true },
      });

      if (!existing) {
        await tx.membershipBranch.create({
          data: { tenantId, membershipId: membership.id, branchId },
        });

        await this.audit.record(
          {
            tenantId,
            branchId,
            actorUserId: context.userId,
            action: 'staff.assign',
            entityType: 'membership_branch',
            entityId: `${membership.id}:${branchId}`,
            metadata: { userId },
          },
          tx,
        );
      }

      return this.view(membership);
    });
  }

  private view(membership: MemberRow): StaffView {
    return {
      userId: membership.user.id,
      fullName: membership.user.fullName,
      email: membership.user.email,
      membershipStatus: membership.status,
      roles: membership.roles.map((entry) => entry.role.name).sort((a, b) => a.localeCompare(b)),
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
