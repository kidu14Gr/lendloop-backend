import { HttpStatus, Injectable } from '@nestjs/common';
import { AppException } from '../../common/errors/app.exception.js';
import { ErrorCode } from '../../common/errors/error-codes.js';
import {
  type Category,
  type CategoryScope,
  Prisma,
} from '../../generated/prisma/client.js';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import type {
  CategoryTab,
  CreateCategoryInput,
  ListCategoriesQuery,
  UpdateCategoryInput,
} from './catalog.schemas.js';
import { localize } from './localize.js';

/** null = global category (platform-managed); otherwise the owning community. */
export type CategoryOwner = string | null;

export interface CategoryNode {
  id: string;
  slug: string;
  scope: CategoryScope;
  name: string;
  description: string | null;
  icon: string | null;
  sortOrder: number;
  /** null for global categories. */
  communityId: string | null;
  children: CategoryNode[];
}

const ORDER = [
  { sortOrder: 'asc' },
  { slug: 'asc' },
] satisfies Prisma.CategoryOrderByWithRelationInput[];

function toNode(category: Category): CategoryNode {
  return {
    id: category.id,
    slug: category.slug,
    scope: category.scope,
    ...localize(category.translations, category.slug),
    icon: category.icon,
    sortOrder: category.sortOrder,
    communityId: category.communityId,
    children: [],
  };
}

/** Admin view: every field, all languages. */
function toAdminView(category: Category) {
  return {
    id: category.id,
    slug: category.slug,
    scope: category.scope,
    translations: category.translations,
    parentId: category.parentId,
    communityId: category.communityId,
    icon: category.icon,
    sortOrder: category.sortOrder,
    isActive: category.isActive,
    createdAt: category.createdAt,
    updatedAt: category.updatedAt,
  };
}

/** Does a category with `scope` show on `tab`? */
export function scopeFitsTab(scope: CategoryScope, tab: CategoryTab): boolean {
  return scope === 'BOTH' || scope === tab;
}

@Injectable()
export class CategoriesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /**
   * Active categories as a two-level tree in the request's language: global
   * ones plus (optionally) one community's own. A child is hidden when its
   * parent is inactive or doesn't fit the tab.
   */
  async tree(query: ListCategoriesQuery): Promise<CategoryNode[]> {
    const rows = await this.prisma.category.findMany({
      where: {
        isActive: true,
        OR: [
          { communityId: null },
          ...(query.communityId ? [{ communityId: query.communityId }] : []),
        ],
        ...(query.scope && { scope: { in: [query.scope, 'BOTH'] } }),
      },
      orderBy: ORDER,
    });

    const roots = new Map<string, CategoryNode>();
    for (const row of rows) {
      if (!row.parentId) roots.set(row.id, toNode(row));
    }
    for (const row of rows) {
      if (row.parentId) roots.get(row.parentId)?.children.push(toNode(row));
    }
    return [...roots.values()];
  }

  /** All categories of one owner (incl. inactive), with every language. */
  async adminList(owner: CategoryOwner) {
    const rows = await this.prisma.category.findMany({
      where: { communityId: owner },
      orderBy: [{ parentId: { sort: 'asc', nulls: 'first' } }, ...ORDER],
    });
    return rows.map(toAdminView);
  }

  async create(owner: CategoryOwner, input: CreateCategoryInput) {
    return this.withSlugCheck(input.slug, () =>
      this.prisma.$transaction(async (tx) => {
        if (input.parentId) {
          await this.validateParent(tx, owner, input.parentId, input.scope);
        }
        const category = await tx.category.create({
          data: {
            communityId: owner,
            slug: input.slug,
            scope: input.scope,
            translations: input.translations,
            parentId: input.parentId ?? null,
            icon: input.icon ?? null,
            sortOrder: input.sortOrder,
            isActive: input.isActive,
          },
        });
        await this.audit.record(
          {
            action: 'category.created',
            entityType: 'category',
            entityId: category.id,
            communityId: owner,
            metadata: { slug: category.slug, scope: category.scope },
          },
          tx,
        );
        return toAdminView(category);
      }),
    );
  }

  async update(owner: CategoryOwner, id: string, input: UpdateCategoryInput) {
    return this.prisma.$transaction(async (tx) => {
      const current = await tx.category.findFirst({
        where: { id, communityId: owner },
      });
      if (!current) throw this.notFound();

      const scope = input.scope ?? current.scope;
      const parentId =
        input.parentId === undefined ? current.parentId : input.parentId;

      if (
        parentId &&
        (parentId !== current.parentId || scope !== current.scope)
      ) {
        await this.validateParent(tx, owner, parentId, scope, current.id);
      }
      if (
        input.scope &&
        input.scope !== current.scope &&
        input.scope !== 'BOTH'
      ) {
        // Narrowing a parent's scope must not strand children of another scope.
        const misfit = await tx.category.count({
          where: { parentId: id, scope: { notIn: [input.scope] } },
        });
        if (misfit) throw this.invalidParent('children_scope');
      }

      const category = await tx.category.update({
        where: { id },
        data: {
          scope: input.scope,
          translations: input.translations,
          parentId: input.parentId,
          icon: input.icon,
          sortOrder: input.sortOrder,
          isActive: input.isActive,
        },
      });
      await this.audit.record(
        {
          action: 'category.updated',
          entityType: 'category',
          entityId: id,
          communityId: owner,
          metadata: { changes: input as Prisma.InputJsonObject },
        },
        tx,
      );
      return toAdminView(category);
    });
  }

  /**
   * For Rentals (Phase 6) and Neighbor Share (Phase 8): the category must be
   * active, global or owned by `communityId`, and allowed on `tab`.
   */
  async assertUsable(
    categoryId: string,
    communityId: string,
    tab: CategoryTab,
  ): Promise<Category> {
    const category = await this.prisma.category.findUnique({
      where: { id: categoryId },
      include: { parent: { select: { isActive: true } } },
    });
    const reason = !category
      ? 'not_found'
      : !category.isActive || category.parent?.isActive === false
        ? 'inactive'
        : category.communityId !== null && category.communityId !== communityId
          ? 'community'
          : !scopeFitsTab(category.scope, tab)
            ? 'scope'
            : null;
    if (reason || !category) {
      throw new AppException(
        ErrorCode.CATEGORY_NOT_USABLE,
        HttpStatus.UNPROCESSABLE_ENTITY,
        { params: { reason: reason ?? 'not_found', tab } },
      );
    }
    return category;
  }

  /**
   * Parent rules: exists, is top-level (two levels max), belongs to the same
   * owner or is global, and its scope covers the child's.
   */
  private async validateParent(
    tx: Prisma.TransactionClient,
    owner: CategoryOwner,
    parentId: string,
    scope: CategoryScope,
    selfId?: string,
  ): Promise<void> {
    if (parentId === selfId) throw this.invalidParent('self');
    const parent = await tx.category.findUnique({ where: { id: parentId } });
    if (!parent) throw this.invalidParent('not_found');
    if (parent.parentId) throw this.invalidParent('too_deep');
    if (parent.communityId !== null && parent.communityId !== owner) {
      throw this.invalidParent('community');
    }
    if (parent.scope !== 'BOTH' && parent.scope !== scope) {
      throw this.invalidParent('scope');
    }
    if (selfId && (await tx.category.count({ where: { parentId: selfId } }))) {
      throw this.invalidParent('has_children');
    }
  }

  private async withSlugCheck<T>(
    slug: string,
    fn: () => Promise<T>,
  ): Promise<T> {
    try {
      return await fn();
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new AppException(ErrorCode.SLUG_TAKEN, HttpStatus.CONFLICT, {
          params: { slug },
        });
      }
      throw error;
    }
  }

  private invalidParent(reason: string): AppException {
    return new AppException(
      ErrorCode.CATEGORY_INVALID_PARENT,
      HttpStatus.UNPROCESSABLE_ENTITY,
      { params: { reason } },
    );
  }

  private notFound(): AppException {
    return new AppException(ErrorCode.NOT_FOUND, HttpStatus.NOT_FOUND, {
      message: 'Category not found',
    });
  }
}
