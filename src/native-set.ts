import { OrderedMembers } from './ordered-members.js';
import type { Meta } from './data-meta.js';
import { addMeta, assertArrayLength, emptyMeta, type Budget, type Store } from './data.js';
import { checkCollectionInput } from './collection-input.js';

// Only this module creates published Set views. No writable Set receiver or
// backing iterator capable of revealing it is handed to application callbacks.
const contents = new WeakMap<object, OrderedMembers>();
class SetView {
  get size() {
    return contents.get(this)!.size;
  }
  has(value: unknown) {
    return contents.get(this)!.has(value);
  }
  values() {
    return contents.get(this)!.values();
  }
  keys() {
    return this.values();
  }
  *entries() {
    for (const v of this.values()) yield [v, v];
  }
  [Symbol.iterator]() {
    return this.values();
  }
  forEach(fn: (v: unknown, key: unknown, owner: SetView) => void, receiver?: unknown) {
    if (typeof fn !== 'function') throw new TypeError('Expected a callback');
    for (const v of this.values()) Reflect.apply(fn, receiver, [v, v, this]);
  }
}
Object.freeze(SetView.prototype);
export function members(value: object) {
  return contents.get(value);
}

/** All entries must already be immutable values owned by this store. */
export function publishSet(values: Set<unknown>, store: Store, budget: Budget): object {
  assertArrayLength(values.size, store.limits);
  const meta = emptyMeta(budget);
  meta.collections = 1;
  meta.arity = values.size;
  let last: unknown;
  for (const value of values) {
    budget.spend();
    addMeta(meta, store.info(value, budget), 0, store.limits);
    last = value;
  }
  return publishOrdered(OrderedMembers.from(values, store, budget, true, last), meta, store, budget);
}
export function publishOrdered(values: OrderedMembers, meta: Meta, store: Store, budget: Budget) {
  budget.allocation?.reserve(2);
  const view = new SetView();
  contents.set(view, values);
  return store.finish(view, meta, budget);
}

export function importSet(input: object, visit: (value: unknown) => unknown, store: Store, budget: Budget) {
  // Frozen fixtures can shadow the native mutators. Never run these methods
  // or user iterators. Native intrinsics verify the receiver's internal slots.
  checkCollectionInput(input, false, budget);
  const values = new Set();
  for (const value of Set.prototype.values.call(input)) {
    assertArrayLength(values.size + 1, store.limits);
    budget.allocation?.reserve(1);
    values.add(visit(value));
  }
  return publishSet(values, store, budget);
}
