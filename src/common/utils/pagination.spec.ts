import { cursorArgs, paginationQuerySchema, toPage } from './pagination.js';

describe('pagination', () => {
  it('defaults and bounds the limit', () => {
    expect(paginationQuerySchema.parse({})).toEqual({ limit: 20 });
    expect(paginationQuerySchema.parse({ limit: '5' }).limit).toBe(5);
    expect(() => paginationQuerySchema.parse({ limit: '500' })).toThrow();
  });

  it('builds Prisma cursor args', () => {
    expect(cursorArgs({ limit: 10 })).toEqual({ take: 11 });
    const cursor = '0198c0de-0000-7000-8000-000000000000';
    expect(cursorArgs({ limit: 10, cursor })).toEqual({
      take: 11,
      cursor: { id: cursor },
      skip: 1,
    });
  });

  it('detects whether there is a next page', () => {
    const rows = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
    expect(toPage(rows, 2)).toEqual({
      items: [{ id: 'a' }, { id: 'b' }],
      nextCursor: 'b',
    });
    expect(toPage(rows, 3)).toEqual({ items: rows, nextCursor: null });
  });
});
