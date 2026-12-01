import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { AppException } from '../../common/errors/app.exception.js';
import { ErrorCode } from '../../common/errors/error-codes.js';
import { cursorArgs, toPage } from '../../common/utils/pagination.js';
import {
  type CommunityRole,
  type Membership,
  Prisma,
} from '../../generated/prisma/client.js';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { ObjectStorage } from '../../infra/storage/object-storage.js';
import {
  buildObjectKey,
  UPLOAD_POLICIES,
} from '../../infra/storage/upload-policy.js';
import { AuditService } from '../audit/audit.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { parseCommunitySettings } from './communities.schemas.js';
import { InviteCodesService } from './invite-codes.service.js';
import {
  assertCanApply,
  type MembershipAction,
  nextMembershipStatus,
} from './membership-rules.js';
import type {
  ApplyInput,
  ListMembershipsQuery,
} from './memberships.schemas.js';

type ReviewAction = Exclude<MembershipAction, 'leave'>;

const listInclude = {
  user: {
    select: {
      id: true,
      displayName: true,
      avatarUrl: true,
      email: true,
      phone: true,
    },
  },
  inviteCode: { select: { code: true } },
} satisfies Prisma.MembershipInclude;

type MembershipWithUser = Prisma.MembershipGetPayload<{
  include: typeof listInclude;
}>;

/** The applicant's own view of their membership. */
function toOwnView(m: Membership) {
  return {
    id: m.id,
    communityId: m.communityId,
    role: m.role,
    status: m.status,
    addressLine: m.addressLine,
    applicantNote: m.applicantNote,
    rejectionReason: m.rejectionReason,
    /** A proof-of-residence document has been uploaded. */
    hasProof: m.proofFileKey !== null,
    createdAt: m.createdAt,
    reviewedAt: m.reviewedAt,
    joinedAt: m.joinedAt,
  };
}

const PROOF_KEY_PATTERN =
  /^memberships\/[0-9a-f-]{36}\/[0-9a-f-]{36}\.(jpg|png|webp|heic|pdf)$/;

/**
 * Moderators see who the members are; admins (who approve) additionally see
 * contact details and the address used to verify residency.
 */
function toAdminView(
  m: MembershipWithUser,
  includePrivate: boolean,
  proofUrl: string | null = null,
) {
  return {
    id: m.id,
    communityId: m.communityId,
    role: m.role,
    status: m.status,
    applicantNote: m.applicantNote,
    rejectionReason: m.rejectionReason,
    createdAt: m.createdAt,
    reviewedAt: m.reviewedAt,
    joinedAt: m.joinedAt,
    user: {
      id: m.user.id,
      displayName: m.user.displayName,
      avatarUrl: m.user.avatarUrl,
      ...(includePrivate && { email: m.user.email, phone: m.user.phone }),
    },
    ...(includePrivate && {
      addressLine: m.addressLine,
      inviteCode: m.inviteCode?.code ?? null,
      /** Short-lived link to the proof-of-residence document, if any. */
      proofUrl,
    }),
  };
}

@Injectable()
export class MembershipsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly inviteCodes: InviteCodesService,
    private readonly storage: ObjectStorage,
    private readonly notifications: NotificationsService,
  ) {}

  private readonly logger = new Logger(MembershipsService.name);

  // ── Applicant side ─────────────────────────────────────────────

  /** Submit (or re-submit after rejection / leaving) an application. */
  async apply(userId: string, communityId: string, input: ApplyInput) {
    try {
      const membership = await this.prisma.$transaction(async (tx) => {
        const community = await tx.community.findUnique({
          where: { id: communityId },
        });
        if (!community) throw this.notFound('Community not found');
        if (!community.isActive) {
          throw new AppException(
            ErrorCode.COMMUNITY_INACTIVE,
            HttpStatus.CONFLICT,
          );
        }

        const existing = await tx.membership.findUnique({
          where: { userId_communityId: { userId, communityId } },
        });
        assertCanApply(existing?.status);

        let inviteCodeId: string | null = null;
        if (input.inviteCode) {
          inviteCodeId = await this.inviteCodes.redeem(
            tx,
            communityId,
            input.inviteCode,
          );
        } else if (
          parseCommunitySettings(community.settings).requireInviteCode
        ) {
          throw new AppException(
            ErrorCode.INVITE_CODE_REQUIRED,
            HttpStatus.UNPROCESSABLE_ENTITY,
          );
        }

        const data = {
          role: 'MEMBER' as const,
          status: 'PENDING' as const,
          addressLine: input.addressLine,
          applicantNote: input.applicantNote ?? null,
          inviteCodeId,
          reviewedById: null,
          reviewedAt: null,
          rejectionReason: null,
          joinedAt: null,
        };
        const saved = existing
          ? await tx.membership.update({ where: { id: existing.id }, data })
          : await tx.membership.create({
              data: { userId, communityId, ...data },
            });

        await this.audit.record(
          {
            action: existing ? 'membership.reapplied' : 'membership.applied',
            entityType: 'membership',
            entityId: saved.id,
            communityId,
            metadata: { withInviteCode: inviteCodeId !== null },
          },
          tx,
        );
        return saved;
      });
      await this.notifyAdminsOfApplication(communityId, userId, membership.id);
      return toOwnView(membership);
    } catch (error) {
      // Two simultaneous first applications: the second hits the unique key.
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new AppException(
          ErrorCode.MEMBERSHIP_PENDING,
          HttpStatus.CONFLICT,
        );
      }
      throw error;
    }
  }

  async getMine(userId: string, communityId: string) {
    const membership = await this.prisma.membership.findUnique({
      where: { userId_communityId: { userId, communityId } },
    });
    if (!membership)
      throw this.notFound('You have not applied to this community');
    return toOwnView(membership);
  }

  /** Leave the community, or withdraw a pending application. */
  async leave(userId: string, communityId: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const membership = await tx.membership.findUnique({
        where: { userId_communityId: { userId, communityId } },
      });
      if (!membership)
        throw this.notFound('You have not applied to this community');

      const to = nextMembershipStatus('leave', membership.status);
      await this.assertKeepsAnAdmin(tx, membership);
      await this.updateIfUnchanged(tx, membership, 'leave', {
        status: to,
        role: 'MEMBER',
      });
      await this.audit.record(
        {
          action: 'membership.left',
          entityType: 'membership',
          entityId: membership.id,
          communityId,
          metadata: { from: membership.status, role: membership.role },
        },
        tx,
      );
    });
  }

  // ── Proof of residence (optional, while PENDING) ───────────────

  /** Step 1: signed URL to upload a document (photo or PDF) for the admins. */
  async requestProofUpload(
    userId: string,
    communityId: string,
    file: { contentType: string; contentLength: number },
  ) {
    const membership = await this.pendingMembership(userId, communityId);
    const key = buildObjectKey(
      `memberships/${membership.id}`,
      'residenceProof',
      file.contentType,
    );
    return { key, ...(await this.storage.createUpload(key, file)) };
  }

  /** Step 2: attach the uploaded document (replaces a previous one). */
  async confirmProof(userId: string, communityId: string, key: string) {
    const membership = await this.pendingMembership(userId, communityId);
    if (
      !PROOF_KEY_PATTERN.test(key) ||
      !key.startsWith(`memberships/${membership.id}/`)
    ) {
      throw this.uploadNotFound();
    }
    const stored = await this.storage.stat(key);
    if (!stored) throw this.uploadNotFound();
    if (stored.size > UPLOAD_POLICIES.residenceProof.maxBytes) {
      throw new AppException(
        ErrorCode.UPLOAD_TOO_LARGE,
        HttpStatus.UNPROCESSABLE_ENTITY,
        { params: { maxBytes: UPLOAD_POLICIES.residenceProof.maxBytes } },
      );
    }

    const updated = await this.prisma.membership.update({
      where: { id: membership.id },
      data: { proofFileKey: key },
    });
    if (membership.proofFileKey && membership.proofFileKey !== key) {
      await this.storage
        .delete(membership.proofFileKey)
        .catch((error: unknown) =>
          this.logger.warn('Could not delete replaced proof document', {
            error: error instanceof Error ? error.message : String(error),
          }),
        );
    }
    return toOwnView(updated);
  }

  private async pendingMembership(userId: string, communityId: string) {
    const membership = await this.prisma.membership.findUnique({
      where: { userId_communityId: { userId, communityId } },
    });
    if (!membership)
      throw this.notFound('You have not applied to this community');
    if (membership.status !== 'PENDING') {
      throw new AppException(
        ErrorCode.MEMBERSHIP_INVALID_TRANSITION,
        HttpStatus.CONFLICT,
        {
          message: 'Proof can only be added while the application is pending',
          params: { action: 'upload_proof', status: membership.status },
        },
      );
    }
    return membership;
  }

  private uploadNotFound(): AppException {
    return new AppException(
      ErrorCode.UPLOAD_NOT_FOUND,
      HttpStatus.UNPROCESSABLE_ENTITY,
      { message: 'Upload the file to the signed URL first' },
    );
  }

  // ── Admin side ─────────────────────────────────────────────────

  async list(
    communityId: string,
    query: ListMembershipsQuery,
    includePrivate: boolean,
  ) {
    const rows = await this.prisma.membership.findMany({
      where: {
        communityId,
        status: query.status,
        role: query.role,
        ...(query.q && {
          user: { displayName: { contains: query.q, mode: 'insensitive' } },
        }),
      },
      include: listInclude,
      orderBy: { id: 'asc' },
      ...cursorArgs(query),
    });
    const page = toPage(rows, query.limit);
    return {
      ...page,
      items: await Promise.all(
        page.items.map((m) => this.toAdminViewWithProof(m, includePrivate)),
      ),
    };
  }

  /** approve / reject / suspend / reinstate */
  async review(
    actorId: string,
    communityId: string,
    membershipId: string,
    action: ReviewAction,
    reason?: string,
  ) {
    const updated = await this.prisma.$transaction(async (tx) => {
      const membership = await this.findInCommunity(
        tx,
        communityId,
        membershipId,
      );
      if (action === 'suspend' && membership.userId === actorId) {
        throw new AppException(
          ErrorCode.CANNOT_TARGET_SELF,
          HttpStatus.CONFLICT,
          { message: 'Leave the community instead of suspending yourself' },
        );
      }
      const to = nextMembershipStatus(action, membership.status);
      if (action === 'suspend') await this.assertKeepsAnAdmin(tx, membership);

      const now = new Date();
      const result = await this.updateIfUnchanged(tx, membership, action, {
        status: to,
        ...(action === 'approve' && {
          reviewedById: actorId,
          reviewedAt: now,
          joinedAt: now,
          rejectionReason: null,
        }),
        ...(action === 'reject' && {
          reviewedById: actorId,
          reviewedAt: now,
          rejectionReason: reason ?? null,
        }),
      });
      await this.audit.record(
        {
          action: `membership.${PAST_TENSE[action]}`,
          entityType: 'membership',
          entityId: membership.id,
          communityId,
          metadata: {
            userId: membership.userId,
            from: membership.status,
            to,
            ...(reason && { reason }),
          },
        },
        tx,
      );
      return result;
    });
    if (action === 'approve' || action === 'reject') {
      const community = await this.prisma.community.findUnique({
        where: { id: communityId },
        select: { name: true },
      });
      await this.notifications.notify(
        [updated.userId],
        action === 'approve' ? 'membership.approved' : 'membership.rejected',
        {
          communityId,
          communityName: community?.name,
          membershipId: updated.id,
        },
      );
    }
    return this.getAdminView(updated.id);
  }

  async changeRole(
    actorId: string,
    communityId: string,
    membershipId: string,
    role: CommunityRole,
  ) {
    await this.prisma.$transaction(async (tx) => {
      const membership = await this.findInCommunity(
        tx,
        communityId,
        membershipId,
      );
      if (membership.userId === actorId) {
        throw new AppException(
          ErrorCode.CANNOT_TARGET_SELF,
          HttpStatus.CONFLICT,
          { message: 'Ask another admin to change your role' },
        );
      }
      if (membership.status !== 'ACTIVE') {
        throw new AppException(
          ErrorCode.MEMBERSHIP_INVALID_TRANSITION,
          HttpStatus.CONFLICT,
          {
            message: 'Only active members can have their role changed',
            params: { action: 'change_role', status: membership.status },
          },
        );
      }
      if (membership.role === role) return;
      if (role !== 'ADMIN') await this.assertKeepsAnAdmin(tx, membership);

      await tx.membership.update({
        where: { id: membership.id },
        data: { role },
      });
      await this.audit.record(
        {
          action: 'membership.role_changed',
          entityType: 'membership',
          entityId: membership.id,
          communityId,
          metadata: {
            userId: membership.userId,
            from: membership.role,
            to: role,
          },
        },
        tx,
      );
    });
    return this.getAdminView(membershipId);
  }

  // ── Helpers ────────────────────────────────────────────────────

  /** Tells the community's admins a new application is waiting. */
  private async notifyAdminsOfApplication(
    communityId: string,
    applicantId: string,
    membershipId: string,
  ): Promise<void> {
    const [admins, community, applicant] = await Promise.all([
      this.prisma.membership.findMany({
        where: { communityId, role: 'ADMIN', status: 'ACTIVE' },
        select: { userId: true },
      }),
      this.prisma.community.findUnique({
        where: { id: communityId },
        select: { name: true },
      }),
      this.prisma.user.findUnique({
        where: { id: applicantId },
        select: { displayName: true },
      }),
    ]);
    await this.notifications.notify(
      admins.map((a) => a.userId),
      'membership.applied',
      {
        communityId,
        communityName: community?.name,
        actorName: applicant?.displayName,
        membershipId,
      },
      { exclude: applicantId },
    );
  }

  private async getAdminView(id: string) {
    const membership = await this.prisma.membership.findUniqueOrThrow({
      where: { id },
      include: listInclude,
    });
    return this.toAdminViewWithProof(membership, true);
  }

  private async toAdminViewWithProof(
    m: MembershipWithUser,
    includePrivate: boolean,
  ) {
    const proofUrl =
      includePrivate && m.proofFileKey
        ? await this.storage.downloadUrl(m.proofFileKey)
        : null;
    return toAdminView(m, includePrivate, proofUrl);
  }

  private async findInCommunity(
    tx: Prisma.TransactionClient,
    communityId: string,
    id: string,
  ): Promise<Membership> {
    const membership = await tx.membership.findFirst({
      where: { id, communityId },
    });
    if (!membership) throw this.notFound('Membership not found');
    return membership;
  }

  /**
   * Applies the change only if the status is still what we read, so two
   * admins acting at once can't both "approve" (the loser gets 409).
   */
  private async updateIfUnchanged(
    tx: Prisma.TransactionClient,
    membership: Membership,
    action: MembershipAction,
    data: Prisma.MembershipUncheckedUpdateManyInput,
  ): Promise<Membership> {
    const { count } = await tx.membership.updateMany({
      where: { id: membership.id, status: membership.status },
      data,
    });
    if (count === 0) {
      const current = await tx.membership.findUniqueOrThrow({
        where: { id: membership.id },
      });
      nextMembershipStatus(action, current.status); // throws with the real status
    }
    return tx.membership.findUniqueOrThrow({ where: { id: membership.id } });
  }

  /**
   * A community must keep at least one active admin. Locks the community
   * row so concurrent demotions are serialized and can't remove the last two
   * admins at the same time.
   */
  private async assertKeepsAnAdmin(
    tx: Prisma.TransactionClient,
    membership: Membership,
  ): Promise<void> {
    if (membership.role !== 'ADMIN' || membership.status !== 'ACTIVE') return;
    await tx.$queryRaw`SELECT 1 FROM "communities" WHERE "id" = ${membership.communityId}::uuid FOR UPDATE`;
    const otherAdmins = await tx.membership.count({
      where: {
        communityId: membership.communityId,
        role: 'ADMIN',
        status: 'ACTIVE',
        id: { not: membership.id },
      },
    });
    if (otherAdmins === 0) {
      throw new AppException(ErrorCode.LAST_ADMIN, HttpStatus.CONFLICT, {
        message: 'Promote another admin first',
      });
    }
  }

  private notFound(message: string): AppException {
    return new AppException(ErrorCode.NOT_FOUND, HttpStatus.NOT_FOUND, {
      message,
    });
  }
}

const PAST_TENSE: Record<ReviewAction, string> = {
  approve: 'approved',
  reject: 'rejected',
  suspend: 'suspended',
  reinstate: 'reinstated',
};
