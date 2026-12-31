import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { TenantContext } from '../tenant/tenant-context';
import { TenantPrismaService } from '../tenant/tenant-prisma.service';
import { parseCreateRole, parseRoleRef } from './roles.dto';

export interface RoleView {
  id: string;
  name: string;
  description: string | null;
  /** How many members of the pharmacy hold this role. */
  memberCount: number;
  createdAt: Date;
}

export interface MemberRolesView {
  userId: string;
  fullName: string;
  /** The roles the member holds after this call, by name, sorted. */
  roles: string[];
}

/**
 * The pharmacy's own roles, and who holds them.
 *
 * A role is the pharmacy's word for a job, so this API does not carry a fixed list: it records the names the pharmacy
 * uses and which members hold them. A role is not a permission, and nothing here grants access to anything. Section 4
 * leaves authorization to the owner, and this is the data that enforcement will read when it exists.
 */
@Injectable()
export class RolesService {
  constructor(
    private readonly tenantPrisma: TenantPrismaService,
    private readonly audit: AuditService,
  ) {}

  async list(tenantId: string): Promise<RoleView[]> {
    return this.tenantPrisma.run(tenantId, async (tx) => {
      const roles = await tx.role.findMany({
        where: { tenantId },
        select: {
          id: true,
          name: true,
          description: true,
          createdAt: true,
          _count: { select: { memberships: true } },
        },
        orderBy: { name: 'asc' },
      });

      return roles.map((role) => ({
        id: role.id,
        name: role.name,
        description: role.description,
        memberCount: role._count.memberships,
        createdAt: role.createdAt,
      }));
    });
  }

  async create(context: TenantContext, body: unknown): Promise<RoleView> {
    const input = parseCreateRole(body);
    const { tenantId } = context;

    return this.tenantPrisma.run(tenantId, async (tx) => {
      try {
        const role = await tx.role.create({
          data: { tenantId, name: input.name, description: input.description ?? null },
          select: { id: true, name: true, description: true, createdAt: true },
        });

        await this.audit.record(
          {
            tenantId,
            actorUserId: context.userId,
            action: 'role.create',
            entityType: 'role',
            entityId: role.id,
            metadata: { name: role.name },
          },
          tx,
        );

        return { ...role, memberCount: 0 };
      } catch (error) {
        // Two roles with one name in one pharmacy would make every reading of a person's roles ambiguous.
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
          throw new ConflictException(`This pharmacy already has a role called ${input.name}`);
        }
        throw error;
      }
    });
  }

  /** Gives a member a role. Giving the same role twice is the same fact written twice, so it changes nothing. */
  async grant(context: TenantContext, userId: string, body: unknown): Promise<MemberRolesView> {
    const { roleId } = parseRoleRef(body);
    const { tenantId } = context;

    return this.tenantPrisma.run(tenantId, async (tx) => {
      const member = await this.assertMember(tx, tenantId, userId);
      const role = await tx.role.findFirst({
        where: { id: roleId, tenantId },
        select: { id: true, name: true },
      });
      if (!role) {
        throw new NotFoundException(`Role ${roleId} is not a role in this pharmacy`);
      }

      const held = await tx.membershipRole.findUnique({
        where: { membershipId_roleId: { membershipId: member.id, roleId } },
        select: { membershipId: true },
      });

      if (!held) {
        await tx.membershipRole.create({
          data: { tenantId, membershipId: member.id, roleId },
        });

        await this.audit.record(
          {
            tenantId,
            actorUserId: context.userId,
            action: 'member.role.grant',
            entityType: 'membership_role',
            entityId: `${member.id}:${roleId}`,
            metadata: { userId, role: role.name },
          },
          tx,
        );
      }

      return this.rolesOf(tx, tenantId, member.id, userId, member.user.fullName);
    });
  }

  /**
   * Takes a role away. Unlike a branch assignment, a role is a link with nothing to remember, so the row goes; the
   * audit log keeps the grant and the revocation apart.
   */
  async revoke(context: TenantContext, userId: string, roleId: string): Promise<MemberRolesView> {
    const { tenantId } = context;

    return this.tenantPrisma.run(tenantId, async (tx) => {
      const member = await this.assertMember(tx, tenantId, userId);
      const role = await tx.role.findFirst({
        where: { id: roleId, tenantId },
        select: { id: true, name: true },
      });
      if (!role) {
        throw new NotFoundException(`Role ${roleId} is not a role in this pharmacy`);
      }

      const held = await tx.membershipRole.findUnique({
        where: { membershipId_roleId: { membershipId: member.id, roleId } },
        select: { membershipId: true },
      });
      if (!held) {
        throw new NotFoundException(`This member does not hold the role ${role.name}`);
      }

      await tx.membershipRole.delete({
        where: { membershipId_roleId: { membershipId: member.id, roleId } },
      });

      await this.audit.record(
        {
          tenantId,
          actorUserId: context.userId,
          action: 'member.role.revoke',
          entityType: 'membership_role',
          entityId: `${member.id}:${roleId}`,
          metadata: { userId, role: role.name },
        },
        tx,
      );

      return this.rolesOf(tx, tenantId, member.id, userId, member.user.fullName);
    });
  }

  private async rolesOf(
    tx: Prisma.TransactionClient,
    tenantId: string,
    membershipId: string,
    userId: string,
    fullName: string,
  ): Promise<MemberRolesView> {
    const rows = await tx.membershipRole.findMany({
      where: { tenantId, membershipId },
      select: { role: { select: { name: true } } },
    });

    return {
      userId,
      fullName,
      roles: rows.map((row) => row.role.name).sort((a, b) => a.localeCompare(b)),
    };
  }

  private async assertMember(
    tx: Prisma.TransactionClient,
    tenantId: string,
    userId: string,
  ): Promise<{ id: string; user: { fullName: string } }> {
    const membership = await tx.membership.findUnique({
      where: { tenantId_userId: { tenantId, userId } },
      select: { id: true, user: { select: { fullName: true } } },
    });
    if (!membership) {
      throw new NotFoundException(`User ${userId} is not a member of this pharmacy`);
    }
    return membership;
  }
}
