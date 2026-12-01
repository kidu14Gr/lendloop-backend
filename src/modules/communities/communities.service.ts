import { HttpStatus, Injectable } from '@nestjs/common';
import { AppException } from '../../common/errors/app.exception.js';
import { ErrorCode } from '../../common/errors/error-codes.js';
import {
  cursorArgs,
  type PaginationQuery,
  toPage,
} from '../../common/utils/pagination.js';
import {
  type Community,
  Prisma,
  type User,
} from '../../generated/prisma/client.js';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import {
  type CreateCommunityInput,
  parseCommunitySettings,
  type UpdateCommunityInput,
} from './communities.schemas.js';

/** Public shape of a community (what any signed-in user may see). */
function toView(community: Community, memberCount?: number) {
  return {
    id: community.id,
    name: community.name,
    slug: community.slug,
    description: community.description,
    city: community.city,
    country: community.country,
    timezone: community.timezone,
    currency: community.currency,
    defaultLocale: community.defaultLocale,
    supportedLocales: community.supportedLocales,
    isActive: community.isActive,
    settings: parseCommunitySettings(community.settings),
    ...(memberCount !== undefined && { memberCount }),
    createdAt: community.createdAt,
  };
}

export type CommunityView = ReturnType<typeof toView>;

@Injectable()
export class CommunitiesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async create(input: CreateCommunityInput): Promise<CommunityView> {
    try {
      const community = await this.prisma.$transaction(async (tx) => {
        const created = await tx.community.create({
          data: {
            ...input,
            settings: parseCommunitySettings(input.settings),
          },
        });
        await this.audit.record(
          {
            action: 'community.created',
            entityType: 'community',
            entityId: created.id,
            communityId: created.id,
          },
          tx,
        );
        return created;
      });
      return toView(community, 0);
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new AppException(ErrorCode.SLUG_TAKEN, HttpStatus.CONFLICT, {
          params: { slug: input.slug },
        });
      }
      throw error;
    }
  }

  /** Active communities (all of them for SUPER_ADMIN). */
  async list(user: User, query: PaginationQuery) {
    const rows = await this.prisma.community.findMany({
      where: user.platformRole === 'SUPER_ADMIN' ? {} : { isActive: true },
      orderBy: { id: 'asc' },
      ...cursorArgs(query),
    });
    const page = toPage(rows, query.limit);
    return { ...page, items: page.items.map((c) => toView(c)) };
  }

  async getById(id: string): Promise<CommunityView> {
    const community = await this.findOrThrow({ id });
    return toView(community, await this.countActiveMembers(id));
  }

  async getBySlug(slug: string): Promise<CommunityView> {
    const community = await this.findOrThrow({ slug });
    return toView(community, await this.countActiveMembers(community.id));
  }

  async update(
    user: User,
    id: string,
    input: UpdateCommunityInput,
  ): Promise<CommunityView> {
    if (input.isActive !== undefined && user.platformRole !== 'SUPER_ADMIN') {
      throw new AppException(ErrorCode.FORBIDDEN, HttpStatus.FORBIDDEN, {
        message: 'Only platform admins can open or close a community',
        params: { missing: ['platform.communities.manage'] },
      });
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      const current = await tx.community.findUnique({ where: { id } });
      if (!current) throw this.notFound();
      if (
        input.defaultLocale &&
        !current.supportedLocales.includes(input.defaultLocale)
      ) {
        throw new AppException(
          ErrorCode.VALIDATION_FAILED,
          HttpStatus.BAD_REQUEST,
          {
            message: 'Request validation failed',
            details: [
              {
                field: 'defaultLocale',
                message: 'Must be one of the supported locales',
              },
            ],
          },
        );
      }

      const { settings, ...fields } = input;
      const community = await tx.community.update({
        where: { id },
        data: {
          ...fields,
          ...(settings && {
            settings: {
              ...parseCommunitySettings(current.settings),
              ...settings,
            },
          }),
        },
      });
      await this.audit.record(
        {
          action: 'community.updated',
          entityType: 'community',
          entityId: id,
          communityId: id,
          metadata: { changes: input as Prisma.InputJsonObject },
        },
        tx,
      );
      return community;
    });
    return toView(updated, await this.countActiveMembers(id));
  }

  /** For other modules: the community or 404. */
  async findOrThrow(
    where: Prisma.CommunityWhereUniqueInput,
  ): Promise<Community> {
    const community = await this.prisma.community.findUnique({ where });
    if (!community) throw this.notFound();
    return community;
  }

  private countActiveMembers(communityId: string): Promise<number> {
    return this.prisma.membership.count({
      where: { communityId, status: 'ACTIVE' },
    });
  }

  private notFound(): AppException {
    return new AppException(ErrorCode.NOT_FOUND, HttpStatus.NOT_FOUND, {
      message: 'Community not found',
    });
  }
}
