import { CowError, type Draft, type Snapshot } from './types.js';
import {
  type Budget,
  type Data,
  type Meta,
  type Store,
  arrayLength,
  assertArrayLength,
  importScalar,
  isObject,
  own,
  put,
  setLength,
} from './data.js';
import { DraftNode } from './draft-node.js';
import { activeSessions } from './draft-lookup.js';
import { finalize } from './finalize.js';
import { validateKey, patchKey, writeFirstScalar, v8Insert, insertWideField } from './draft-key.js';
import { shiftDense } from './shift.js';
import { runRecipe } from './recipe.js';
export class Session {
  #states?: WeakMap<object, DraftNode>;
  #indexed = 0;
  readonly #drafts: DraftNode[] = [];
  inputAliases?: Map<object, object | null>;
  setAppends?: WeakMap<object, object>;
  verifiedShifts?: WeakMap<object, object>;
  verifiedFields?: WeakMap<object, { base: object; key: string }>;
  #root: DraftNode;
  private open = true;
  private constructor(
    readonly store: Store,
    readonly budget: Budget,
    base: object,
    readonly allowCollections: boolean,
    baseMeta?: Meta,
  ) {
    this.#root = this.#node(base, undefined, undefined, undefined, baseMeta);
  }
  get draft(): object {
    return this.#root.proxy;
  }
  get isDirty(): boolean {
    return this.#root.dirty;
  }
  /** Commit only after the entire result is ready. Revocation always runs without a charge. */
  static run<Result>(
    store: Store,
    budget: Budget,
    base: object,
    operation: (session: Session) => Result,
    allowCollections?: boolean,
    baseMeta?: Meta,
  ): Result {
    const meta = baseMeta ?? store.info(base, budget);
    const collections = allowCollections ?? !!meta.collections;
    budget.allocation?.reserve(3); // Session bookkeeping, proxy table and revocation list.
    const session = new Session(store, budget, base, collections, meta);
    activeSessions.push(session);
    try {
      // Exhaustion wins even when a callback catches it and then throws a different error.
      let result: Result;
      try {
        result = operation(session);
      } finally {
        budget.check();
      }
      session.open = false;
      return result;
    } finally {
      activeSessions.pop();
      // An exception leaves the session active here. Let the original error
      // propagate after revoking every proxy, including detached children.
      session.open = false;
      const drafts = session.#drafts;
      for (let i = 0; i < drafts.length; i++) drafts[i]!.revoke();
      drafts.length = 0;
    }
  }
  /** Direct recipe runner avoiding a per-call wrapper closure in produce(). */
  static runRecipe<T extends object>(
    store: Store,
    budget: Budget,
    base: object,
    recipe: (draft: Draft<T>) => void | undefined,
    allowCollections: boolean,
    baseMeta: Meta,
  ): Snapshot<T> {
    budget.allocation?.reserve(3);
    const session = new Session(store, budget, base, allowCollections, baseMeta);
    activeSessions.push(session);
    try {
      let result: Snapshot<T>;
      try {
        result = runRecipe<T>(session, recipe);
      } finally {
        budget.check();
      }
      session.open = false;
      return result;
    } finally {
      activeSessions.pop();
      session.open = false;
      const drafts = session.#drafts;
      for (let i = 0; i < drafts.length; i++) drafts[i]!.revoke();
      drafts.length = 0;
    }
  }
  check(): void {
    if (!this.open) throw new CowError('DRAFT', 'Closed draft session');
    this.budget.spend();
  }
  #node(base: object, parent: DraftNode | undefined, key: string | undefined, parentIndex?: number, baseMeta?: Meta): DraftNode {
    this.check();
    this.budget.allocation?.reserve(9); // Draft, target, revocation record and registrations.
    const node = new DraftNode(this, base, parent, key, parentIndex, baseMeta);
    this.#drafts.push(node);
    return node;
  }
  stateOf(value: object): DraftNode | undefined {
    const list = this.#drafts;
    let table = this.#states;
    if (!table) {
      if (list.length <= 8) {
        for (let i = 0; i < list.length; i++) if (list[i]!.proxy === value) return list[i];
        return undefined;
      }
      table = this.#states = new WeakMap<object, DraftNode>();
    }
    for (let i = this.#indexed; i < list.length; i++) {
      const n = list[i]!;
      table.set(n.proxy, n);
    }
    this.#indexed = list.length;
    return table.get(value);
  }
  readObject(node: DraftNode, key: string, raw: object, mayBeDraft = node.copy !== undefined || node.collection !== undefined): unknown {
    // Owned bases contain published children. Only a copy or a collection write can
    // hold a draft that the recipe explicitly moved or aliased into this slot.
    if (mayBeDraft && this.stateOf(raw)) return raw;
    let child = node.child(key);
    if (!child || child.base !== raw) {
      this.budget.allocation?.reserve(node.children ? (child ? 0 : 1) : 2);
      child = this.#node(raw, node, key);
      node.remember(key, child);
    }
    return child.proxy;
  }
  /** Fast path when the caller just minted a brand-new key guaranteed absent from node.children. */
  readFreshObject(node: DraftNode, key: string, raw: object, mayBeDraft: boolean, parentIndex?: number): unknown {
    if (mayBeDraft && this.stateOf(raw)) return raw;
    this.budget.allocation?.reserve(node.children ? 1 : 2);
    const child = this.#node(raw, node, key, parentIndex);
    node.remember(key, child);
    return child.proxy;
  }
  /** Indexed read path for dense array elements, avoiding Map string hashing. */
  readArrayObject(node: DraftNode, idx: number, key: string, raw: object): unknown {
    if (node.copy !== undefined && this.stateOf(raw)) return raw;
    let child = node.childAt(idx, key);
    if (!child || child.base !== raw) {
      this.budget.allocation?.reserve(node.children ? (child ? 0 : 1) : 2);
      child = this.#node(raw, node, key, idx);
      node.remember(key, child);
    }
    return child.proxy;
  }
  read(node: DraftNode, key: string, raw = node.value(key)): unknown {
    return isObject(raw) ? this.readObject(node, key, raw) : raw;
  }
  shift(node: DraftNode): unknown {
    return shiftDense(node, (n, start) => this.dirty(n, start));
  }
  mark(node: DraftNode): void {
    let n: DraftNode | undefined = node; // Propagate only along live original edges.
    while (n && !n.dirty) {
      this.budget.spend();
      if (this.budget.allocation && !n.collection) n.materialize();
      n.dirty = true;
      const p: DraftNode | undefined = n.parent;
      if (!p || n.parentKey === undefined || (n.parentIndex >= 0 ? p.childAt(n.parentIndex, n.parentKey) : p.child(n.parentKey)) !== n)
        break;
      if (!p.copy || p.removedIndex !== undefined) {
        n.nextDirty = p.dirtyChild;
        p.dirtyChild = n;
      }
      n = p;
    }
  }
  dirty(node: DraftNode, start = 0): object {
    if (node.copy) {
      if (node.insertedKey !== undefined) node.insertedKey = undefined;
      if (node.deletedKey !== undefined) node.deletedKey = undefined;
      if (node.removedIndex !== undefined) node.removedIndex = undefined;
      if (node.verifiedMeta !== undefined) node.verifiedMeta = undefined;
      return node.copy;
    }
    this.mark(node);
    return node.materialize(start);
  }
  normalize(value: unknown): Data {
    if (!isObject(value)) return importScalar(value, this.budget);
    if (this.stateOf(value)) return value;
    return this.store.import(value, this.budget, this.store.limits.maxDepth, this.allowCollections);
  }
  write(node: DraftNode, key: string, value: unknown): void {
    if (writeFirstScalar(node, key, value)) return;
    const src = node.source;
    if (node.array && key === 'length') {
      if (typeof value !== 'number') throw new CowError('TYPE', 'Array length must be a number');
      const old = arrayLength(src);
      if (old === value) return;
      assertArrayLength(value, this.store.limits);
      const copy = this.dirty(node);
      if (value < old) {
        this.budget.spend(old - value);
        for (let i = value; i < old; i++) if (own(copy, i)) node.arity--;
        if (node.firstChild && node.firstChild.parentIndex >= value) node.firstChild = undefined;
        if (node.childArr) {
          for (let i = value; i < node.childArr.length; i++) {
            if (node.childArr[i] !== undefined) {
              this.budget.spend();
              node.childArr[i] = undefined;
              node.childCount--;
            }
          }
          if (node.childArr.length > value) node.childArr.length = value;
        }
        if (node.children) {
          for (const k of node.children.keys()) {
            this.budget.spend();
            if (Number(k) >= value) node.children.delete(k);
          }
        }
      }
      this.budget.allocation?.reserve(2 + Math.max(0, value - old)); // Length descriptor and new positions.
      setLength(copy, value);
      return;
    }
    validateKey(node, key);
    const exists = own(src, key);
    if (!node.array && !exists && node.arity >= this.store.limits.maxObjectKeys) throw new CowError('LIMIT', 'Too many object keys');
    const cached = node.child(key);
    if (cached && value === cached.proxy) return;
    const normalized = this.normalize(value);
    if (exists && Object.is(node.copy ? (src as Record<string, unknown>)[key] : node.value(key), normalized) && !cached?.dirty) {
      // Reassigning the base breaks the old draft edge even when its value is unchanged.
      if (cached) node.forget(key);
      return;
    }
    if (!this.budget.allocation && exists && !node.copy && !isObject(normalized)) {
      this.mark(node);
      node.buffer(key, normalized);
      return;
    }
    const singleInsert = !node.dirty && !exists && !node.array && !this.budget.allocation && !this.budget.signal;
    if (v8Insert && singleInsert && node.arity > 3 && node.arity <= 200) return insertWideField(node, key, normalized);
    const copy = this.dirty(node);
    node.forget(key);
    if (!exists) this.budget.allocation?.reserve(node.array ? Math.max(1, Number(key) + 1 - arrayLength(copy)) : 1);
    put(copy, key, normalized, this.budget);
    if (!exists) node.arity++;
    if (singleInsert && (!isObject(normalized) || this.store.has(normalized))) node.insertedKey = key;
  }
  delete(node: DraftNode, key: string): void {
    validateKey(node, key);
    if (!own(node.source, key)) return;
    const singleDelete = !node.dirty && !node.array && !this.budget.allocation && !this.budget.signal;
    if (v8Insert && singleDelete) {
      // Build the copy without the deleted key in one pass so V8 keeps fast properties
      // instead of converting the copy to a dictionary on Reflect.deleteProperty.
      this.mark(node);
      const arity = node.arity;
      this.budget.spend(1 + arity);
      const src = node.base as Record<string, unknown>;
      const out = (arity <= 200 ? Object.setPrototypeOf({}, null) : Object.create(null)) as Record<string, unknown>;
      for (const k in src) {
        if (k !== key) out[k] = src[k];
      }
      node.copy = out;
      node.forget(key);
      node.arity = arity - 1;
      node.deletedKey = key;
      return;
    }
    const copy = this.dirty(node);
    node.forget(key);
    Reflect.deleteProperty(copy, key);
    node.arity--;
    if (singleDelete) node.deletedKey = key;
  }
  /** Patch traversal deliberately does not use public proxy get or inherited properties. */
  locate(path: readonly (string | number)[], length = path.length): DraftNode {
    let n = this.#root;
    for (let i = 0; i < length; i++) {
      const key = path[i]!;
      this.check();
      const k = n.collection ? undefined : patchKey(n, key);
      if (k !== undefined && !own(n.source, k)) throw new CowError('PATCH', 'Missing path segment');
      const v = k === undefined ? n.collection!.at(key) : this.read(n, k);
      const next = isObject(v) ? this.stateOf(v) : undefined;
      if (!next) throw new CowError('PATCH', 'Path traverses a scalar');
      n = next;
    }
    return n;
  }
  /** Replay has already admitted and authorized the root. Subsequent operations
   * resolve paths from this node. All proxies still revoke together on exit. */
  replaceRoot(admitted: object): void {
    this.#root = this.#node(admitted, undefined, undefined);
  }
  finish(withPatches = false): object {
    this.check();
    return finalize(this.#root, this.store, this.budget, withPatches);
  }
}
