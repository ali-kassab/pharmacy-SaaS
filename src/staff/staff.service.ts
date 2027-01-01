import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { TenantContext } from '../tenant/tenant-context';
import { parseDateWindow, parseLimit } from '../common/date-window';
import { TenantPrismaService } from '../tenant/tenant-prisma.service';
import { parseAssignStaff, parseStaffListQuery } from './staff.dto';

export interface StaffView {
  userId: string;
  fullName: string;
  email: string;
  /** The membership status: an invited member can be assigned before they accept, and the list says so. */
  membershipStatus: string;
  /** The roles this member holds in the pharmacy, by name. Empty until roles are given to them. */
  roles: string[];
  /** When this person stopped working at the branch. Null while they work there. */
  endedAt: Date | null;
}

export interface MemberBranchView {
  branchId: string;
  branchName: string;
  branchCode: string;
  /** When the assignment ended. Null while the person works at that branch. */
  endedAt: Date | null;
}

export interface MemberView {
  userId: string;
  fullName: string;
  email: string;
  membershipStatus: string;
  roles: string[];
  /** Every branch the person has been put on, the ones they work at now first, then the ended ones. */
  branches: MemberBranchView[];
}

export interface MemberActivityEntryView {
  id: string;
  action: string;
  entityType: string;
  entityId: string;
  branchId: string | null;
  metadata: Prisma.JsonValue | null;
  createdAt: Date;
}

export interface MemberActivityView {
  userId: string;
  fullName: string;
  from: Date | null;
  until: Date | null;
  /** How many entries are returned. */
  count: number;
  /** Whether the person did more in the window than the page holds. */
  truncated: boolean;
  entries: MemberActivityEntryView[];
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

  async list(tenantId: string, branchId: string, query: unknown = {}): Promise<StaffView[]> {
    const { includeEnded } = parseStaffListQuery(query);

    return this.tenantPrisma.run(tenantId, async (tx) => {
      await this.assertBranch(tx, tenantId, branchId);

      const rows = await tx.membershipBranch.findMany({
        where: includeEnded ? { tenantId, branchId } : { tenantId, branchId, endedAt: null },
        select: { endedAt: true, membership: { select: MEMBER_SELECT } },
      });

      return rows
        .map((row) => this.view(row.membership, row.endedAt))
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
        select: { membershipId: true, endedAt: true },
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

        return this.view(membership, null);
      }

      if (existing.endedAt !== null) {
        // The person worked here before and has come back. The assignment is one row with one end, so the new period
        // clears the end rather than adding a second row, and the audit log keeps the two events apart.
        await tx.membershipBranch.update({
          where: { membershipId_branchId: { membershipId: membership.id, branchId } },
          data: { endedAt: null },
        });

        await this.audit.record(
          {
            tenantId,
            branchId,
            actorUserId: context.userId,
            action: 'staff.assign',
            entityType: 'membership_branch',
            entityId: `${membership.id}:${branchId}`,
            metadata: { userId, again: true },
          },
          tx,
        );

        return this.view(membership, null);
      }

      return this.view(membership, null);
    });
  }

  /**
   * Ends a person's work at one branch. The assignment is kept with the moment it ended, so the list of who works here
   * stops showing them while the record of who worked here survives. Ending an assignment that has already ended
   * changes nothing.
   */
  async end(context: TenantContext, branchId: string, userId: string): Promise<StaffView> {
    const { tenantId } = context;

    return this.tenantPrisma.run(tenantId, async (tx) => {
      await this.assertBranch(tx, tenantId, branchId);

      const membership = await tx.membership.findUnique({
        where: { tenantId_userId: { tenantId, userId } },
        select: MEMBER_SELECT,
      });
      if (!membership) {
        throw new NotFoundException(`User ${userId} is not a member of this pharmacy`);
      }

      const assignment = await tx.membershipBranch.findUnique({
        where: { membershipId_branchId: { membershipId: membership.id, branchId } },
        select: { endedAt: true },
      });
      if (!assignment) {
        throw new NotFoundException(`User ${userId} does not work at this branch`);
      }

      if (assignment.endedAt !== null) {
        return this.view(membership, assignment.endedAt);
      }

      const endedAt = new Date();
      await tx.membershipBranch.update({
        where: { membershipId_branchId: { membershipId: membership.id, branchId } },
        data: { endedAt },
      });

      await this.audit.record(
        {
          tenantId,
          branchId,
          actorUserId: context.userId,
          action: 'staff.end',
          entityType: 'membership_branch',
          entityId: `${membership.id}:${branchId}`,
          metadata: { userId },
        },
        tx,
      );

      return this.view(membership, endedAt);
    });
  }

  private view(membership: MemberRow, endedAt: Date | null): StaffView {
    return {
      userId: membership.user.id,
      fullName: membership.user.fullName,
      email: membership.user.email,
      membershipStatus: membership.status,
      roles: membership.roles.map((entry) => entry.role.name).sort((a, b) => a.localeCompare(b)),
      endedAt,
    };
  }

  /**
   * One member of the pharmacy: who they are, the roles they hold and every branch they have been put on. This is the
   * reading a staff screen opens, and the one a person asking what they are in this pharmacy gets back.
   */
  async member(tenantId: string, userId: string): Promise<MemberView> {
    return this.tenantPrisma.run(tenantId, async (tx) => {
      const membership = await tx.membership.findUnique({
        where: { tenantId_userId: { tenantId, userId } },
        select: {
          ...MEMBER_SELECT,
          branches: {
            select: {
              branchId: true,
              endedAt: true,
              branch: { select: { name: true, code: true } },
            },
          },
        },
      });
      if (!membership) {
        throw new NotFoundException(`User ${userId} is not a member of this pharmacy`);
      }

      const branches = membership.branches
        .map((row) => ({
          branchId: row.branchId,
          branchName: row.branch.name,
          branchCode: row.branch.code,
          endedAt: row.endedAt,
        }))
        .sort((left, right) => {
          // The branches the person works at now come first, then the ones that ended, each by branch name.
          if ((left.endedAt === null) !== (right.endedAt === null)) {
            return left.endedAt === null ? -1 : 1;
          }
          return left.branchName.localeCompare(right.branchName);
        });

      return {
        userId: membership.user.id,
        fullName: membership.user.fullName,
        email: membership.user.email,
        membershipStatus: membership.status,
        roles: membership.roles.map((entry) => entry.role.name).sort((a, b) => a.localeCompare(b)),
        branches,
      };
    });
  }

  /**
   * What one member did in this pharmacy, newest first, read from the append-only audit log.
   *
   * This is the activity history section 8 asks for: every recorded action carries the actor, so a pharmacy can see who
   * changed what and when. The log cannot be edited or deleted, so this reading can only ever return history.
   */
  async activity(tenantId: string, userId: string, query: unknown): Promise<MemberActivityView> {
    const window = parseDateWindow(query as Record<string, unknown>);
    const problems: string[] = [];
    const limit = parseLimit((query as Record<string, unknown>).limit, 50, 200, problems);
    if (problems.length > 0) {
      throw new BadRequestException(problems);
    }

    return this.tenantPrisma.run(tenantId, async (tx) => {
      const membership = await tx.membership.findUnique({
        where: { tenantId_userId: { tenantId, userId } },
        select: { user: { select: { fullName: true } } },
      });
      if (!membership) {
        throw new NotFoundException(`User ${userId} is not a member of this pharmacy`);
      }

      const where: Prisma.AuditLogWhereInput = { tenantId, actorUserId: userId };
      if (window.from !== undefined || window.until !== undefined) {
        where.createdAt = {};
        if (window.from !== undefined) {
          (where.createdAt as Prisma.DateTimeFilter).gte = window.from;
        }
        if (window.until !== undefined) {
          (where.createdAt as Prisma.DateTimeFilter).lt = window.until;
        }
      }

      const entries = await tx.auditLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: limit + 1,
        select: {
          id: true,
          action: true,
          entityType: true,
          entityId: true,
          branchId: true,
          metadata: true,
          createdAt: true,
        },
      });

      const truncated = entries.length > limit;
      const page = truncated ? entries.slice(0, limit) : entries;

      return {
        userId,
        fullName: membership.user.fullName,
        from: window.from ?? null,
        until: window.until ?? null,
        count: page.length,
        truncated,
        entries: page,
      };
    });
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
