import { z } from 'zod';

/**
 * Cursor pagination over UUIDv7 ids (which sort by creation time). Stable
 * under inserts, unlike offset pagination.
 *
 * Usage:
 *   const rows = await prisma.x.findMany({ where, orderBy: { id: 'asc' }, ...cursorArgs(query) });
 *   return toPage(rows, query.limit);
 */
export const paginationQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  /** `nextCursor` from the previous page. */
  cursor: z.uuid().optional(),
});

export type PaginationQuery = z.infer<typeof paginationQuerySchema>;

export interface Page<T> {
  items: T[];
  /** Pass as `cursor` to get the next page; null on the last page. */
  nextCursor: string | null;
}

/** Prisma `take`/`cursor`/`skip` for one page (fetches one extra row to detect more). */
export function cursorArgs(query: PaginationQuery) {
  return {
    take: query.limit + 1,
    ...(query.cursor && { cursor: { id: query.cursor }, skip: 1 }),
  };
}

export function toPage<T extends { id: string }>(
  rows: T[],
  limit: number,
): Page<T> {
  const hasMore = rows.length > limit;
  const items = hasMore ? rows.slice(0, limit) : rows;
  return { items, nextCursor: hasMore ? items[items.length - 1].id : null };
}
