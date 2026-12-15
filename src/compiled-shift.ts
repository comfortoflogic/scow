import { type Budget, type Meta, emptyMeta, shallow } from './data.js';
import { defaultStore as store } from './default-store.js';

/** The plan discards the removed value. Its receiver is an owned, dense
 * array, so all surviving slots can be copied directly from the snapshot. */
export function shiftArray(base: unknown[], before: Meta, budget: Budget): object {
  if (!before.arity) return base;
  const removed = store.info(base[0], budget);
  const meta = emptyMeta(budget);
  meta.arity = before.arity - 1;
  meta.nodes = before.nodes - removed.nodes;
  meta.units = before.units - removed.units;
  meta.depth = before.depth;
  if (removed.depth > 0 && removed.depth + 1 === before.depth) {
    // The removed occurrence reached the old maximum. One equally deep
    // survivor proves the height; otherwise inspect every surviving child.
    // Aliases contribute separately to size, but do not change this maximum.
    meta.depth = 1;
    for (let i = 1; i < before.arity && meta.depth < before.depth; i++) {
      budget.spend();
      meta.depth = Math.max(meta.depth, store.info(base[i], budget).depth + 1);
    }
  }
  return store.finish(shallow(base, budget, before.arity, 1), meta, budget);
}
