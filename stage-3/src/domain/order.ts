/** Names and ids compare as strings, character by character, never by locale. */
export function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Where an item with `key` is, or belongs, in a list sorted by `keyOf`: the index of the
 * first item whose key is not before it.
 */
export function lowerBound<Item, Key>(
  items: readonly Item[],
  key: Key,
  compare: (item: Item, key: Key) => number,
): number {
  let low = 0;
  let high = items.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (compare(items[middle]!, key) < 0) low = middle + 1;
    else high = middle;
  }
  return low;
}
