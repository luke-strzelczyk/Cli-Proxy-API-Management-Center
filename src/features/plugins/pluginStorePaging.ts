export const PLUGIN_STORE_PAGE_SIZE = 24;

export type StorePage<T> = {
  items: T[];
  /** 1-based, clamped to the pages that exist. */
  page: number;
  pageCount: number;
  /** 1-based position of the first and last item shown; both 0 for an empty list. */
  from: number;
  to: number;
};

/** One page of the filtered store. A page past the end (the list shrank) shows the last one. */
export const paginateStore = <T>(
  entries: readonly T[],
  requestedPage: number,
  pageSize: number = PLUGIN_STORE_PAGE_SIZE
): StorePage<T> => {
  const pageCount = Math.max(1, Math.ceil(entries.length / pageSize));
  const page = Math.min(Math.max(1, Math.trunc(requestedPage) || 1), pageCount);
  const start = (page - 1) * pageSize;
  const items = entries.slice(start, start + pageSize);
  return {
    items,
    page,
    pageCount,
    from: items.length > 0 ? start + 1 : 0,
    to: start + items.length,
  };
};
