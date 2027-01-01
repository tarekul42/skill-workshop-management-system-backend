/**
 * Shared pagination normalization.
 *
 * Every list endpoint must cap `limit` the same way QueryBuilder.paginate()
 * does (max 100), so a client cannot request an unbounded populated list
 * with ?limit=100000. Invalid values (NaN, negative, zero) fall back to
 * page 1 / the endpoint's default limit instead of producing a negative
 * skip, which MongoDB rejects.
 */
export const MAX_PAGE_LIMIT = 100;

export const normalizePagination = (
  page: unknown,
  limit: unknown,
  defaultLimit = 10,
): { page: number; limit: number; skip: number } => {
  const parsedPage = Math.floor(Number(page));
  const parsedLimit = Math.floor(Number(limit));

  const safePage =
    Number.isFinite(parsedPage) && parsedPage >= 1 ? parsedPage : 1;
  const safeLimit =
    Number.isFinite(parsedLimit) && parsedLimit >= 1
      ? Math.min(parsedLimit, MAX_PAGE_LIMIT)
      : Math.min(defaultLimit, MAX_PAGE_LIMIT);

  return {
    page: safePage,
    limit: safeLimit,
    skip: (safePage - 1) * safeLimit,
  };
};
