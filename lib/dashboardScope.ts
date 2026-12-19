/**
 * Dashboard query scope for property managers.
 *
 * Leases, transactions and maintenance requests on a managed property belong to its landlord,
 * so filtering by the signed-in user's id alone gives a manager zeros. A manager's scope is
 * every property they own or manage. A landlord manages none, so they have no scope (null) and
 * their queries stay exactly as they were.
 */

/**
 * What scopeToUser needs from a Supabase filter builder; `.eq` and `.or` both return the builder
 * itself. Not used as a generic constraint: checking Supabase's generic builder against any
 * method shape is too deep for TypeScript (TS2589), so callers' types pass through untouched.
 */
type Scopable = { eq(column: string, value: string): unknown; or(filters: string): unknown };

/** PostgREST `or` filter: rows the user owns by `column`, or rows on one of `propertyIds`. */
export function ownedOrOnProperties(column: string, userId: string, propertyIds: string[]): string {
  return `${column}.eq.${userId},property_id.in.(${propertyIds.join(',')})`;
}

/** No scope: the user's own rows (`.eq`, as before). With a scope: own rows plus rows on those properties. */
export function scopeToUser<Q extends object>(
  query: Q,
  column: string,
  userId: string,
  scopeIds: string[] | null,
): Q {
  const q = query as unknown as Scopable;
  return (scopeIds ? q.or(ownedOrOnProperties(column, userId, scopeIds)) : q.eq(column, userId)) as Q;
}
