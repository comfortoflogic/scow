import { Budget, type Store, type Meta, addMeta, emptyMeta, isObject } from './data.js';
import { end, entryValue, CollectionStore, type CollectionState, type CollectionKey } from './collection-store.js';
import { checkCollectionInput } from './collection-input.js';

/** The public receiver has no native Map slots. Only this module can obtain
 * the trie and its insertion-order links from a published view. */
const tables = new WeakMap<object, OrderedMap>();
export function table(value: object) {
  return tables.get(value);
}
export class OrderedMap {
  constructor(
    readonly ctx: CollectionStore,
    readonly state: CollectionState,
  ) {}
  get size() {
    return this.state.size;
  }
  has(key: unknown, budget: Budget) {
    return !!this.entry(key, budget);
  }
  *values(budget: Budget) {
    for (const [key] of this.entries(budget)) yield key;
  }
  entry(key: unknown, budget: Budget) {
    if (
      isObject(key)
        ? !this.ctx.data.has(key)
        : !(key == null || typeof key === 'string' || typeof key === 'boolean' || Number.isFinite(key))
    )
      return;
    return this.ctx.get(this.state, key as CollectionKey, budget);
  }
  *entries(budget: Budget): IterableIterator<[CollectionKey, unknown]> {
    for (let k = this.state.first; k !== end;) {
      const entry = this.ctx.getOwned(this.state, k, budget)!;
      budget.allocation?.reserve(3);
      yield [k, entryValue(this.state, entry)];
      k = entry.next;
    }
  }
  value(key: unknown, budget: Budget) {
    const entry = this.entry(key, budget);
    return entry && entryValue(this.state, entry);
  }
  publish(meta: Meta, budget: Budget) {
    budget.allocation?.reserve(2);
    const view = new MapView();
    tables.set(view, this);
    return this.ctx.data.finish(view, meta, budget);
  }
}
class MapView {
  get size() {
    return tables.get(this)!.size;
  }
  has(k: unknown) {
    const t = tables.get(this)!;
    return !!t.entry(k, new Budget(t.ctx.data.limits));
  }
  get(k: unknown) {
    const t = tables.get(this)!;
    return t.value(k, new Budget(t.ctx.data.limits));
  }
  entries() {
    const t = tables.get(this)!;
    return t.entries(new Budget(t.ctx.data.limits));
  }
  *keys() {
    for (const [k] of this.entries()) yield k;
  }
  *values() {
    for (const [, v] of this.entries()) yield v;
  }
  [Symbol.iterator]() {
    return this.entries();
  }
  forEach(fn: Function, receiver?: unknown) {
    if (typeof fn !== 'function') throw new TypeError('Expected a callback');
    for (const [k, v] of this.entries()) Reflect.apply(fn, receiver, [v, k, this]);
  }
}
Object.freeze(MapView.prototype);

/** The same visitor admits keys and values so repeated object references keep
 * their identity and cycles passing through a Map key are detected. */
export function importMap(input: object, visit: (v: unknown) => unknown, store: Store, budget: Budget) {
  checkCollectionInput(input, true, budget);
  budget.allocation?.reserve(11);
  const ctx = new CollectionStore(store, false, store.limits.maxArrayLength, true);
  const state: CollectionState = { first: end, last: end, size: 0, nodes: 1, units: 0 };
  const owner = {},
    meta = emptyMeta(budget);
  meta.collections = 1;
  for (const [k, v] of Map.prototype.entries.call(input)) {
    const key = visit(k) as CollectionKey,
      value = visit(v);
    ctx.update(state, key, value, false, owner, budget);
    addMeta(meta, store.info(key, budget), 0, store.limits);
    addMeta(meta, store.info(value, budget), 0, store.limits);
  }
  meta.arity = state.size;
  return new OrderedMap(ctx, state).publish(meta, budget);
}
