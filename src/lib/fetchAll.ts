/**
 * Supabase returns at most 1,000 rows per request. Lists that can grow past that (Show Cards, Transaction
 * History) were silently cut off at 1,000: found 10 Dec 2026 when Colton saw only half his case cards and a
 * Bargain Bin total that crept down as new cards pushed older ones out of the first 1,000 (TD: row cap).
 *
 * fetchAllRows asks for the rows a page at a time until a short page comes back. `page(from, to)` must build
 * the full query (filters and a stable order, ending with a unique column such as id) and apply .range(from, to).
 */
export const PAGE_ROWS = 1000;

export async function fetchAllRows<T>(
  page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>,
): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE_ROWS) {
    const { data, error } = await page(from, from + PAGE_ROWS - 1);
    if (error) throw error;
    const got = data || [];
    rows.push(...got);
    if (got.length < PAGE_ROWS) return rows;
  }
}
