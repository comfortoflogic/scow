import { editTrie, lookup, type Trie } from './champ.js';
import { MapValues } from './map-values.js';
import { isObject, scalarMeta, type Store, type Data, type Meta } from './data.js';
import { Budget } from './budget.js';
import { CowError, type Scalar, type Snapshot } from './types.js';

export type CollectionKey = Scalar | Snapshot<object>;
export const end = Symbol('end');
type Link = CollectionKey | typeof end;
export interface Entry {
  prev: Link;
  next: Link;
  value: Data;
  // Only a promoted native Map row has a slot. Its inline value is cleared
  // so the current key index cannot retain an obsolete version of the row.
  slot?: number;
}
export interface CollectionState {
  values?: MapValues;
  root?: Trie<CollectionKey, Entry>;
  first: Link;
  last: Link;
  size: number;
  nodes: number;
  units: number;
}
export function entryValue(state: CollectionState, entry: Entry): Data {
  return entry.slot === undefined ? entry.value : state.values!.get(entry.slot);
}

/** One context per collection family. Only admissible, immutable engine-owned
 * objects receive an identity hash. Hash collisions still compare keys exactly. */
export class CollectionStore {
  readonly #identities = new WeakMap<object, number>();
  #next = 1;
  constructor(
    readonly data: Store,
    readonly set: boolean,
    private readonly keyLimit = data.limits.maxObjectKeys,
    private readonly allowCollections = false,
  ) {}
  hash(key: CollectionKey, budget: Budget): number {
    budget.spend();
    if (typeof key === 'number' && (key | 0) === key) return Math.imul(key, 0x9e3779b1) >>> 0;
    if (isObject(key)) {
      if (!this.data.has(key)) throw new CowError('OWNERSHIP', 'Collection object keys require a snapshot from this engine');
      const known = this.#identities.get(key);
      if (known !== undefined) return known;
      budget.allocation?.reserve(1);
      const hash = Math.imul(this.#next++, 0x9e3779b1) >>> 0;
      this.#identities.set(key, hash);
      return hash;
    }
    scalarMeta(key, budget);
    const text = String(key);
    budget.spend(text.length);
    let hash = typeof key === 'string' ? 1 : 2;
    for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
    return hash >>> 0;
  }
  /** Fast hash for keys already proven to be admitted members of this collection. */
  private ownedHash(key: CollectionKey, budget: Budget): number {
    budget.spend();
    if (typeof key === 'number' && (key | 0) === key) return Math.imul(key, 0x9e3779b1) >>> 0;
    if (isObject(key)) {
      const known = this.#identities.get(key);
      if (known !== undefined) return known;
      return -1;
    }
    const text = String(key);
    budget.spend(text.length);
    let hash = typeof key === 'string' ? 1 : 2;
    for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
    return hash >>> 0;
  }
  /** Fast lookup for keys already proven to be admitted members of this collection. */
  getOwned(state: CollectionState, key: CollectionKey, budget: Budget): Entry | undefined {
    if (typeof key === 'number' && (key | 0) === key) {
      budget.spend();
      return lookup(state.root, Math.imul(key, 0x9e3779b1) >>> 0, key, budget);
    }
    const hash = this.ownedHash(key, budget);
    return hash < 0 ? undefined : lookup(state.root, hash, key, budget);
  }
  get(state: CollectionState, key: CollectionKey, budget: Budget): Entry | undefined {
    return lookup(state.root, this.hash(key, budget), key, budget);
  }
  /** Validate and total the entire logical key/value contribution before any
   * private edit. The root counts as one node. Each new value is detached by
   * ordinary snapshot admission, with this same public call's limits. */
  update(
    state: CollectionState,
    key: CollectionKey,
    raw: unknown,
    remove: boolean,
    owner: object,
    budget: Budget,
    checkTotals = true,
    pageReplacements = false,
    alreadyOwned = false,
    knownOldInfo?: Meta,
    knownNextInfo?: Meta,
    knownAbsent = false,
  ): boolean {
    // Match native Map iteration's normalization of negative zero keys.
    if (key === 0) key = 0;
    const hash = this.hash(key, budget);
    const old = knownAbsent ? undefined : lookup(state.root, hash, key, budget);
    if (remove && !old) return false;
    const value =
      remove || this.set
        ? true
        : alreadyOwned
          ? (raw as Data)
          : this.data.import(raw, budget, this.data.limits.maxDepth, this.allowCollections);
    const before = old && entryValue(state, old);
    if (!remove && old && Object.is(before, value)) return false;
    const delta = remove ? -1 : old ? 0 : 1;
    let nodes = state.nodes;
    let units = state.units;
    const { limits } = budget;
    if (delta !== 0) {
      const keyInfo = this.data.info(key, budget);
      const oldInfo = !this.set && old ? (knownOldInfo ?? this.data.info(before, budget)) : undefined;
      const info = !this.set && !remove ? (knownNextInfo ?? this.data.info(value, budget)) : undefined;
      nodes += delta * keyInfo.nodes + (info?.nodes ?? 0) - (oldInfo?.nodes ?? 0);
      units += delta * keyInfo.units + (info?.units ?? 0) - (oldInfo?.units ?? 0);
      if (
        state.size + delta > this.keyLimit ||
        (checkTotals && (nodes > limits.maxNodes || units > limits.maxStringUnits)) ||
        (!remove && 1 + Math.max(keyInfo.depth, info?.depth ?? 0) > limits.maxDepth)
      ) {
        throw new CowError('LIMIT', 'Collection size/depth limit exceeded');
      }
    } else if (!this.set) {
      // Replacing an existing Map value keeps key count and key depth unchanged.
      const oldInfo = knownOldInfo ?? this.data.info(before, budget);
      const info = knownNextInfo ?? this.data.info(value, budget);
      if (oldInfo !== info) {
        nodes += info.nodes - oldInfo.nodes;
        units += info.units - oldInfo.units;
        if ((checkTotals && (nodes > limits.maxNodes || units > limits.maxStringUnits)) || 1 + info.depth > limits.maxDepth) {
          throw new CowError('LIMIT', 'Collection size/depth limit exceeded');
        }
      }
    }
    const write = (target: CollectionKey, targetHash: number, prev: Link, next: Link, contents: Data, slot?: number) => {
      budget.allocation?.reserve(slot === undefined ? 4 : 5);
      const entry: Entry = slot === undefined ? { prev, next, value: contents } : { prev, next, value: undefined, slot };
      state.root = editTrie(state.root, targetHash, target, entry, owner, budget);
    };
    if (remove && old) {
      if (old.slot !== undefined) {
        const pages = state.values!.editable(owner, budget);
        pages.release(old.slot, budget);
        state.values = pages.live ? pages : undefined;
      }
      if (old.prev === end) state.first = old.next;
      else {
        const prevHash = this.ownedHash(old.prev, budget);
        const prev = lookup(state.root, prevHash, old.prev, budget)!;
        write(old.prev, prevHash, prev.prev, old.next, prev.value, prev.slot);
      }
      if (old.next === end) state.last = old.prev;
      else {
        const nextHash = this.ownedHash(old.next, budget);
        const next = lookup(state.root, nextHash, old.next, budget)!;
        write(old.next, nextHash, old.prev, next.next, next.value, next.slot);
      }
      state.root = editTrie(state.root, hash, key, undefined, owner, budget);
    } else if (old && (old.slot !== undefined || pageReplacements)) {
      const pages = state.values ? state.values.editable(owner, budget) : MapValues.empty(owner, budget);
      state.values = pages;
      if (old.slot === undefined) write(key, hash, old.prev, old.next, undefined, pages.insert(value, budget));
      else pages.set(old.slot, value, budget);
    } else if (old) write(key, hash, old.prev, old.next, value);
    else {
      if (state.last === end) state.first = key;
      else {
        const lastHash = this.ownedHash(state.last, budget);
        const last = lookup(state.root, lastHash, state.last, budget)!;
        write(state.last, lastHash, last.prev, key, last.value, last.slot);
      }
      write(key, hash, state.last, end, value);
      state.last = key;
    }
    state.size += delta;
    state.nodes = nodes;
    state.units = units;
    return true;
  }
}
