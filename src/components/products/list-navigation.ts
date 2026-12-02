// The product list keeps the ids of the page it shows, so the card's ‹ › arrows open the
// previous and the next product of that list. Browser-only, per tab.

export const PRODUCT_LIST_IDS_KEY = "products-list-ids";

/** Neighbours of the product in the last list this tab showed; nulls when it was not there. */
export function productListNeighbours(productId: string): { previousId: string | null; nextId: string | null } {
  try {
    const stored = JSON.parse(sessionStorage.getItem(PRODUCT_LIST_IDS_KEY) ?? "[]") as unknown;
    if (!Array.isArray(stored)) return { previousId: null, nextId: null };
    const ids = stored.filter((id): id is string => typeof id === "string");
    const index = ids.indexOf(productId);
    if (index < 0) return { previousId: null, nextId: null };
    return { previousId: ids[index - 1] ?? null, nextId: ids[index + 1] ?? null };
  } catch {
    return { previousId: null, nextId: null };
  }
}
