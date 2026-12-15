import type { MapEditor, SetEditor, ImmutableMap, ImmutableSet } from './collection-types.js';
export type { MapEditor, SetEditor, ImmutableMap, ImmutableSet } from './collection-types.js';
import { Budget } from './budget.js';
import { CollectionStore, end, type CollectionKey, type CollectionState } from './collection-store.js';
import type { Store } from './data.js';
import { CowError, type Draft, type Snapshot, type OperationOptions, type Value } from './types.js';
import { updateMember } from './set-member.js';
export type { CollectionKey } from './collection-store.js';

import { checkRecipe, editorGate, type Write } from './collection-editor.js';
class Version {
  // Neither the mutable trie nodes nor the token that can edit them leave this module.
  readonly #ctx: CollectionStore;
  readonly #state: CollectionState;
  constructor(ctx: CollectionStore, state: CollectionState) {
    this.#ctx = ctx;
    this.#state = state;
    Object.freeze(this);
  }
  get size(): number {
    return this.#state.size;
  }
  updateMember<T extends object>(key: Snapshot<T>, recipe: (d: Draft<T>) => void | undefined, options?: OperationOptions): Version {
    const budget = new Budget(this.#ctx.data.limits, options?.signal, undefined, options?.autoFreeze);
    try {
      checkRecipe(recipe);
      if (!this.#ctx.data.has(key)) throw new CowError('OWNERSHIP', 'Expected a same-engine snapshot member');
      const state = updateMember(this.#ctx, this.#state, key, recipe, budget);
      if (state === this.#state) return this;
      budget.allocation?.reserve(2);
      return new Version(this.#ctx, state);
    } finally {
      budget.check();
    }
  }
  has(key: CollectionKey, options?: OperationOptions): boolean {
    return (
      this.#ctx.get(this.#state, key, new Budget(this.#ctx.data.limits, options?.signal, undefined, options?.autoFreeze)) !== undefined
    );
  }
  read(key: CollectionKey, options?: OperationOptions): Value {
    return this.#ctx.get(this.#state, key, new Budget(this.#ctx.data.limits, options?.signal, undefined, options?.autoFreeze))
      ?.value as Value;
  }
  entries(): IterableIterator<readonly [CollectionKey, Value]>;
  entries(setPairs: true): IterableIterator<readonly [CollectionKey, CollectionKey]>;
  *entries(setPairs = false): IterableIterator<readonly [CollectionKey, Value | CollectionKey]> {
    const budget = new Budget(this.#ctx.data.limits);
    for (let key = this.#state.first; key !== end;) {
      const entry = this.#ctx.get(this.#state, key, budget)!;
      budget.allocation?.reserve(3);
      yield Object.freeze([key, setPairs ? key : (entry.value as Value)] as const);
      key = entry.next;
    }
  }
  /** One private owner per call. Older roots keep their nodes. A caught error
   * during a write poisons the batch, since link changes could be half applied.
   * Close the editor even when callback code throws or returns a promise. */
  update(run: (write: Write) => unknown, options?: OperationOptions): Version {
    const budget = new Budget(this.#ctx.data.limits, options?.signal, undefined, options?.autoFreeze);
    budget.allocation?.reserve(11); // State, owner token and revocable editor gate.
    const state = { ...this.#state },
      owner = {};
    let changed = false,
      writing = false,
      failed = false,
      failure: unknown;
    const gate = editorGate((key, value, remove) => {
      if (writing) throw new CowError('DRAFT', 'Reentrant collection editor');
      budget.check();
      if (failed) throw failure;
      writing = true;
      try {
        if (this.#ctx.update(state, key, value, remove, owner, budget)) changed = true;
      } catch (error) {
        failed = true;
        failure = error;
        throw error;
      } finally {
        writing = false;
      }
    });
    try {
      if (run(gate.write) !== undefined) throw new CowError('RECIPE', 'Collection recipe must return undefined');
      if (failed) throw failure;
      if (!changed) return this;
      budget.allocation?.reserve(2); // Version and its public wrapper.
      return new Version(this.#ctx, state);
    } finally {
      gate.close();
      budget.check();
    }
  }
}
class MapVersion implements ImmutableMap {
  readonly #version: Version;
  constructor(version: Version) {
    this.#version = version;
    Object.freeze(this);
  }
  get size() {
    return this.#version.size;
  }
  has(key: CollectionKey, options?: OperationOptions) {
    return this.#version.has(key, options);
  }
  get(key: CollectionKey, options?: OperationOptions): Value {
    return this.#version.read(key, options);
  }
  #edit(run: (write: Write) => unknown, options?: OperationOptions): ImmutableMap {
    const next = this.#version.update(run, options);
    return next === this.#version ? this : new MapVersion(next);
  }
  set(key: CollectionKey, value: Value, options?: OperationOptions): ImmutableMap {
    return this.#edit((w) => w(key, value, false), options);
  }
  delete(key: CollectionKey, options?: OperationOptions): ImmutableMap {
    return this.#edit((w) => w(key, undefined, true), options);
  }
  withMutations(recipe: (edit: MapEditor) => void | undefined, options?: OperationOptions): ImmutableMap {
    return this.#edit((w) => {
      checkRecipe(recipe);
      return recipe(
        Object.freeze({
          set: (k: CollectionKey, v: Value) => w(k, v, false),
          delete: (k: CollectionKey) => w(k, undefined, true),
        }),
      );
    }, options);
  }
  [Symbol.iterator]() {
    return this.#version.entries();
  }
}
class SetVersion implements ImmutableSet {
  readonly #version: Version;
  constructor(version: Version) {
    this.#version = version;
    Object.freeze(this);
  }
  get size() {
    return this.#version.size;
  }
  updateMember<T extends object>(key: Snapshot<T>, recipe: (d: Draft<T>) => void | undefined, options?: OperationOptions): ImmutableSet {
    const next = this.#version.updateMember(key, recipe, options);
    return next === this.#version ? this : new SetVersion(next);
  }
  has(key: CollectionKey, options?: OperationOptions) {
    return this.#version.has(key, options);
  }
  #edit(run: (write: Write) => unknown, options?: OperationOptions): ImmutableSet {
    const next = this.#version.update(run, options);
    return next === this.#version ? this : new SetVersion(next);
  }
  add(key: CollectionKey, options?: OperationOptions): ImmutableSet {
    return this.#edit((w) => w(key, true, false), options);
  }
  delete(key: CollectionKey, options?: OperationOptions): ImmutableSet {
    return this.#edit((w) => w(key, undefined, true), options);
  }
  withMutations(recipe: (edit: SetEditor) => void | undefined, options?: OperationOptions): ImmutableSet {
    return this.#edit((w) => {
      checkRecipe(recipe);
      return recipe(
        Object.freeze({
          add: (k: CollectionKey) => w(k, true, false),
          delete: (k: CollectionKey) => w(k, undefined, true),
        }),
      );
    }, options);
  }
  keys() {
    return this.values();
  }
  [Symbol.iterator]() {
    return this.values();
  }
  *values(): IterableIterator<CollectionKey> {
    for (const [member] of this.#version.entries()) yield member;
  }
  entries() {
    return this.#version.entries(true);
  }
  forEach(callback: (value: CollectionKey, key: CollectionKey, set: ImmutableSet) => void, thisArg?: unknown): void {
    if (typeof callback !== 'function') throw new TypeError('Expected a Set callback');
    // Native Set invokes the callback directly, including functions with an own "call" field.
    for (const member of this) Reflect.apply(callback, thisArg, [member, member, this]);
  }
}

/** Factories start empty. Bulk installation uses the same transient transaction
 * as later batch edits. Neither wrapper is admissible as a plain snapshot. */
export function emptyCollection(store: Store, set: false, options?: OperationOptions): ImmutableMap;
export function emptyCollection(store: Store, set: true, options?: OperationOptions): ImmutableSet;
export function emptyCollection(store: Store, set: boolean, options?: OperationOptions): ImmutableMap | ImmutableSet {
  const budget = new Budget(store.limits, options?.signal, undefined, options?.autoFreeze);
  budget.allocation?.reserve(11);
  const ctx = new CollectionStore(store, set);
  const state: CollectionState = { first: end, last: end, size: 0, nodes: 1, units: 0 };
  const version = new Version(ctx, state);
  return set ? new SetVersion(version) : new MapVersion(version);
}
