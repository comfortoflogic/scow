import { Budget, DEFAULT_LIMITS } from './budget.js';
import { end, CollectionStore, type CollectionKey, type CollectionState } from './collection-store.js';
import { isObject, type Store } from './data.js';
import { rekeyMember } from './set-member.js';
import type { Snapshot } from './types.js';

declare const __SCOW_V8__: boolean;
const emptySet = new Set<unknown>();
const setDifference = (Set.prototype as { difference?: (other: ReadonlySet<unknown>) => Set<unknown> }).difference;

export const SMALL_SET_LIMIT = 256;

export function canUseNativeSet(budget: Budget): boolean {
  // V8's Set.prototype.difference clones small Sets in C++ (~0.23 us for 100 items);
  // on JSC the persistent CHAMP trie is faster and allocates less across edits.
  return (
    typeof __SCOW_V8__ !== 'undefined' && __SCOW_V8__ && !budget.allocation && budget.limits.maxOperations === DEFAULT_LIMITS.maxOperations
  );
}

export function cloneNativeSet(source: Set<unknown>): Set<unknown> {
  // On V8, Set.prototype.difference against an empty Set uses a fast C++ table clone.
  return typeof __SCOW_V8__ !== 'undefined' && __SCOW_V8__ && setDifference ? setDifference.call(source, emptySet) : new Set(source);
}

/** The immutable Set facade and draft share private ordered storage. Small V8 Sets
 * (<= 256 entries) use a private native Set behind SetView; larger, counted, or non-V8
 * Sets use the persistent ordered CHAMP trie. Backing storage never leaves this layer. */
export class OrderedMembers {
  readonly ctx?: CollectionStore;
  readonly state?: CollectionState;
  readonly native?: Set<unknown>;
  readonly store: Store;
  readonly last: unknown;

  constructor(ctx: CollectionStore | undefined, state: CollectionState | undefined, native?: Set<unknown>, store?: Store, last?: unknown) {
    this.ctx = ctx;
    this.state = state;
    this.native = native;
    this.store = store ?? ctx!.data;
    this.last = last;
  }
  static fromNative(values: Set<unknown>, last: unknown, store: Store) {
    return new OrderedMembers(undefined, undefined, values, store, last);
  }
  static from(values: Set<unknown>, store: Store, budget: Budget, ownedSet = false, lastValue?: unknown) {
    if (typeof __SCOW_V8__ !== 'undefined' && __SCOW_V8__ && values.size <= SMALL_SET_LIMIT && canUseNativeSet(budget)) {
      const backing = ownedSet ? values : cloneNativeSet(values);
      let last = lastValue;
      if (!ownedSet && values.size > 0) {
        for (const v of backing) last = v;
      }
      return OrderedMembers.fromNative(backing, last, store);
    }
    budget.allocation?.reserve(11);
    const ctx = new CollectionStore(store, true, store.limits.maxArrayLength);
    const state: CollectionState = { first: end, last: end, size: 0, nodes: 1, units: 0 };
    const owner = {};
    for (const v of values) ctx.update(state, v as CollectionKey, true, false, owner, budget);
    return new OrderedMembers(ctx, state);
  }
  get size(): number {
    return typeof __SCOW_V8__ !== 'undefined' && __SCOW_V8__ && this.native !== undefined ? this.native.size : this.state!.size;
  }
  get lastMember(): unknown {
    return typeof __SCOW_V8__ !== 'undefined' && __SCOW_V8__ && this.native !== undefined ? this.last : this.state!.last;
  }
  ensureTrie(budget: Budget): { ctx: CollectionStore; state: CollectionState } {
    if (!(typeof __SCOW_V8__ !== 'undefined' && __SCOW_V8__) || (this.ctx !== undefined && this.state !== undefined)) {
      return { ctx: this.ctx!, state: this.state! };
    }
    const store = this.store;
    budget.allocation?.reserve(11);
    const ctx = new CollectionStore(store, true, store.limits.maxArrayLength);
    const state: CollectionState = { first: end, last: end, size: 0, nodes: 1, units: 0 };
    const owner = {};
    for (const v of this.native!) {
      ctx.update(state, v as CollectionKey, true, false, owner, budget, false, false, true, undefined, undefined, true);
    }
    return { ctx, state };
  }
  has(v: unknown, budget?: Budget): boolean {
    if (typeof __SCOW_V8__ !== 'undefined' && __SCOW_V8__ && this.native !== undefined) {
      budget?.spend();
      return this.native.has(v);
    }
    const b = budget ?? new Budget(this.ctx!.data.limits);
    if (isObject(v) ? !this.ctx!.data.has(v) : !(v == null || typeof v === 'string' || typeof v === 'boolean' || Number.isFinite(v)))
      return false;
    return !!this.ctx!.get(this.state!, v as CollectionKey, b);
  }
  values(budget?: Budget): IterableIterator<unknown> {
    if (typeof __SCOW_V8__ !== 'undefined' && __SCOW_V8__ && this.native !== undefined) {
      if (budget?.guarded) return this.#valuesGuarded(budget);
      return this.native.values();
    }
    return this.#valuesTrie(budget ?? new Budget(this.ctx!.data.limits));
  }
  *#valuesGuarded(budget: Budget): IterableIterator<unknown> {
    for (const v of this.native!) {
      budget.spend();
      yield v;
    }
  }
  *#valuesTrie(budget: Budget): IterableIterator<unknown> {
    const ctx = this.ctx!,
      state = this.state!;
    for (let k = state.first; k !== end;) {
      const current = k;
      yield current;
      k = ctx.getOwned(state, current, budget)!.next;
    }
  }
  [Symbol.iterator]() {
    return this.values();
  }
  append(v: unknown, budget: Budget, knownAbsent = false) {
    if (
      typeof __SCOW_V8__ !== 'undefined' &&
      __SCOW_V8__ &&
      this.native !== undefined &&
      this.native.size < SMALL_SET_LIMIT &&
      canUseNativeSet(budget)
    ) {
      budget.spend(this.native.size + 1);
      const next = cloneNativeSet(this.native);
      const norm = v === 0 ? 0 : v;
      next.add(norm);
      return OrderedMembers.fromNative(next, norm, this.store);
    }
    let ctx: CollectionStore;
    let baseState: CollectionState;
    if (typeof __SCOW_V8__ !== 'undefined' && __SCOW_V8__ && this.ctx === undefined) {
      ({ ctx, state: baseState } = this.ensureTrie(budget));
    } else {
      ctx = this.ctx!;
      baseState = this.state!;
    }
    budget.allocation?.reserve(9);
    const state = { ...baseState };
    ctx.update(state, v as CollectionKey, true, false, {}, budget, true, false, true, undefined, undefined, knownAbsent);
    return new OrderedMembers(ctx, state);
  }
  replace(old: object, next: object, budget: Budget) {
    if (
      typeof __SCOW_V8__ !== 'undefined' &&
      __SCOW_V8__ &&
      this.native !== undefined &&
      this.native.size <= SMALL_SET_LIMIT &&
      canUseNativeSet(budget)
    ) {
      budget.spend(this.native.size + 1);
      const copy = new Set<unknown>();
      let last: unknown;
      for (const v of this.native) {
        const out = v === old ? next : v;
        copy.add(out);
        last = out;
      }
      return OrderedMembers.fromNative(copy, last, this.store);
    }
    let ctx: CollectionStore;
    let state: CollectionState;
    if (typeof __SCOW_V8__ !== 'undefined' && __SCOW_V8__ && this.ctx === undefined) {
      ({ ctx, state } = this.ensureTrie(budget));
    } else {
      ctx = this.ctx!;
      state = this.state!;
    }
    const member = old as Snapshot<object>;
    const entry = ctx.get(state, member, budget)!;
    return new OrderedMembers(ctx, rekeyMember(ctx, state, member, next as Snapshot<object>, entry, budget));
  }
}
