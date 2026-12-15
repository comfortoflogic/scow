import { table } from './native-map.js';
import { sameData } from './schema.js';
import type { Budget, Store } from './data.js';
import type { Key, Value } from './types.js';

/** Position identifies a value in the recipient's ordered Map. A structural
 * change splices key/value slots; a value edit keeps the recipient's key. */
export function diffMap(
  a: object,
  b: object,
  path: readonly Key[],
  store: Store,
  budget: Budget,
  compare: (a: unknown, b: unknown, path: readonly Key[]) => void,
  replace: (path: readonly Key[], v: unknown) => void,
  splice: (path: readonly Key[], index: number, count: number, items: readonly Value[], map?: boolean) => void,
) {
  const old = table(a),
    next = table(b);
  if (!old && !next) return false;
  if (!old || !next) {
    replace(path, b);
    return true;
  }
  budget.allocation?.reserve(2 + 4 * (old.size + next.size));
  const before = [...old.entries(budget)],
    after = [...next.entries(budget)];
  const shortest = Math.min(before.length, after.length);
  const aligned =
    before.length === after.length &&
    before.every(
      ([k], i) =>
        Object.is(k, after[i]![0]) || (!old.has(after[i]![0], budget) && !next.has(k, budget) && sameData(k, after[i]![0], store, budget)),
    );
  const match = (i: number, j: number) => aligned || Object.is(before[i]![0], after[j]![0]);
  const edit = (i: number, j: number) => {
    const from = before[i]![1],
      to = after[j]![1];
    if (!Object.is(from, to)) {
      budget.allocation?.reserve(2 + path.length);
      compare(from, to, Object.freeze([...path, j]));
    }
  };
  let prefix = 0,
    suffix = 0;
  while (prefix < shortest && match(prefix, prefix)) {
    edit(prefix, prefix);
    prefix++;
  }
  while (suffix < shortest - prefix && match(before.length - 1 - suffix, after.length - 1 - suffix)) suffix++;
  if (prefix + suffix !== before.length || prefix + suffix !== after.length) {
    const slots: Value[] = [];
    budget.allocation?.reserve(1 + 2 * (after.length - prefix - suffix));
    for (let i = prefix; i < after.length - suffix; i++) {
      budget.spend();
      const [k, v] = after[i]!;
      slots.push(k as Value, v as Value);
    }
    splice(path, prefix, before.length - prefix - suffix, Object.freeze(slots), true);
  }
  for (let i = suffix; i > 0; i--) edit(before.length - i, after.length - i);
  return true;
}
