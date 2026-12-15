import type { Budget } from './budget.js';
const arraySlice = Array.prototype.slice;
declare const __SCOW_V8__: boolean;
/** Both targets have a null prototype before any data is written. Pack folds
 * the choice at build time. Source consumers use the default construction. */
export function emptyRecord(): Record<string, unknown> {
  return typeof __SCOW_V8__ !== 'undefined' && __SCOW_V8__ ? Object.setPrototypeOf({}, null) : Object.create(null);
}
/** Clone a canonical container shallowly; descendants remain shared. */
export function shallow(o: object, budget: Budget, arity: number, start = 0): object {
  budget.allocation?.reserve(1 + arity);
  budget.spend(1 + arity);
  if (Array.isArray(o)) {
    // Canonical arrays are dense, with no own constructor, accessors or custom prototype.
    // On V8, slice() on a frozen array bails out of fast elements, while array spread
    // uses CreateDataPropertyOrThrow (never invokes inherited setters) via fast memcpy.
    if (typeof __SCOW_V8__ !== 'undefined' && __SCOW_V8__) {
      if (!Object.isFrozen(o)) return arraySlice.call(o, start);
      const copy = [...(o as unknown[])];
      if (start === 0) return copy;
      if (start === 1) {
        copy.shift();
        return copy;
      }
      return arraySlice.call(copy, start);
    }
    return arraySlice.call(o, start);
  }
  if (typeof __SCOW_V8__ !== 'undefined' && __SCOW_V8__) {
    // Up to ~200 keys, Object.setPrototypeOf({}, null) keeps fast-mode hidden classes
    // for compact layouts and fast reads. Above 200 keys, Object.create(null) avoids
    // transition-tree thrashing on copy and fast-map normalization under Object.freeze.
    const result = (arity <= 200 ? Object.setPrototypeOf({}, null) : Object.create(null)) as Record<string, unknown>;
    for (const key in o) result[key] = (o as Record<string, unknown>)[key];
    return result;
  }
  return Object.assign(Object.create(null), o);
}
