import { arrayLength, Budget, getLimits, importScalar, isAnyDraft, isObject, readOwn, Store } from './data.js';
import { defaultStore } from './default-store.js';
import { findLiveDraft, isLiveDraft } from './draft-lookup.js';
import type { DraftNode } from './draft-node.js';
import { MapDraft } from './map-draft.js';
import { table } from './native-map.js';
import { members } from './native-set.js';
import { Session } from './session.js';
import { SetDraft } from './set-draft.js';
import { CowError, type DeepReadonly, type Draft, type Limits, type Snapshot } from './types.js';
import { applyImmerPatches, diffImmer, type ImmerApplyOptions, type ImmerPatch, type ImmerPatchListener } from './immer-patches.js';

export type { ImmerApplyOptions, ImmerPatch as Patch, ImmerPatchListener as PatchListener, ImmerPatchOp } from './immer-patches.js';
export type { Draft, Limits, Snapshot } from './types.js';
export { CowError } from './types.js';

/** Immer-compatible writable draft alias. */
export type WritableDraft<T> = Draft<T>;

/** Immer-compatible deeply readonly alias. */
export type Immutable<T> = T extends object ? Snapshot<T> : T;

export type Objectish = Record<string, unknown> | readonly unknown[] | Map<unknown, unknown> | Set<unknown>;

declare const nothingBrand: unique symbol;
/** Branded symbol type that never widens to `symbol` in arrow-function returns. */
export type Nothing = symbol & { readonly [nothingBrand]: true };
/** Sentinel returned from a recipe to replace the root state with `undefined`. */
export const nothing: Nothing = Symbol.for('scow.immer.nothing') as Nothing;

type ValidRecipeReturnType<State> = State | void | undefined | (State extends undefined ? Nothing : never) | Nothing;

export type Producer<Base, Args extends unknown[] = []> = (base: Base, ...args: Args) => Base;

export interface ImmerConfig extends Partial<Limits> {
  /** Freeze published containers at runtime. Defaults to `true` to match Immer. */
  readonly autoFreeze?: boolean | undefined;
}

const asyncPrototype = Object.getPrototypeOf(async function () {});

/** Module-level default autoFreeze for `@comfortoflogic/scow/immer` (matches Immer's default: true). */
let defaultAutoFreeze = true;

/** Configure the default `autoFreeze` setting for module-level `produce`, `produceWithPatches`, and `applyPatches`. */
export function setAutoFreeze(value: boolean): void {
  if (typeof value !== 'boolean') throw new CowError('TYPE', 'autoFreeze must be a boolean');
  defaultAutoFreeze = value;
}

/** No-op for Immer migration compatibility: Map and Set support is always enabled. */
export function enableMapSet(): void {}

/** No-op for Immer migration compatibility: patch generation and replay are always enabled. */
export function enablePatches(): void {}

/** Returns `true` when `value` is a live scow draft proxy in an active recipe. */
export function isDraft(value: unknown): boolean {
  return isObject(value) && isLiveDraft(value);
}

/** Returns `true` when `value` is an admissible container (plain record, array, Map, Set, or owned snapshot). */
export function isDraftable(value: unknown): boolean {
  if (!isObject(value)) return false;
  if (isLiveDraft(value)) return true;
  if (Array.isArray(value)) return Object.getPrototypeOf(value) === Array.prototype;
  const proto = Object.getPrototypeOf(value);
  return (
    proto === Object.prototype ||
    proto === null ||
    proto === Map.prototype ||
    proto === Set.prototype ||
    table(value) !== undefined ||
    members(value) !== undefined
  );
}

/** Freeze an object shallowly or deeply (Immer-compatible helper). */
export function freeze<T>(obj: T, deep = false): T {
  if (!isObject(obj) || isLiveDraft(obj)) return obj;
  if (!deep) return Object.freeze(obj);
  const seen = new Set<object>();
  const walk = (v: unknown): void => {
    if (!isObject(v) || seen.has(v)) return;
    seen.add(v);
    Object.freeze(v);
    if (Array.isArray(v)) {
      for (let i = 0; i < v.length; i++) walk(v[i]);
    } else if (v instanceof Map) {
      for (const [k, val] of v.entries()) {
        walk(k);
        walk(val);
      }
    } else if (v instanceof Set) {
      for (const val of v.values()) walk(val);
    } else {
      for (const k of Object.keys(v)) walk((v as Record<string, unknown>)[k]);
    }
  };
  walk(obj);
  return obj;
}

/** Type-only cast to mutable Draft<T> (zero runtime cost, Immer-compatible). */
export function castDraft<T>(value: T): Draft<T> {
  return value as unknown as Draft<T>;
}

/** Type-only cast to readonly Immutable<T> (zero runtime cost, Immer-compatible). */
export function castImmutable<T>(value: T): Immutable<T> {
  return value as unknown as Immutable<T>;
}

/** Recursively detach any live draft or owned snapshot into plain JS objects/arrays/Maps/Sets
 * so callers can safely inspect or log current draft state without leaking private engine storage. */
function detachValue(value: unknown, seen: Map<object, unknown>, budget: Budget): unknown {
  if (!isObject(value)) return value;
  const cached = seen.get(value);
  if (cached !== undefined) return cached;

  const liveNode = findLiveDraft(value);
  if (liveNode) return detachNode(liveNode, seen, budget);

  if (Array.isArray(value)) {
    const out: unknown[] = [];
    seen.set(value, out);
    for (let i = 0; i < value.length; i++) out.push(detachValue(value[i], seen, budget));
    return out;
  }
  const mapView = table(value);
  if (mapView) {
    const out = new Map<unknown, unknown>();
    seen.set(value, out);
    for (const [k, v] of mapView.entries(budget)) out.set(detachValue(k, seen, budget), detachValue(v, seen, budget));
    return out;
  }
  const setView = members(value);
  if (setView) {
    const out = new Set<unknown>();
    seen.set(value, out);
    for (const v of setView.values(budget)) out.add(detachValue(v, seen, budget));
    return out;
  }
  if (value instanceof Map) {
    const out = new Map<unknown, unknown>();
    seen.set(value, out);
    for (const [k, v] of value.entries()) out.set(detachValue(k, seen, budget), detachValue(v, seen, budget));
    return out;
  }
  if (value instanceof Set) {
    const out = new Set<unknown>();
    seen.set(value, out);
    for (const v of value.values()) out.add(detachValue(v, seen, budget));
    return out;
  }
  const out: Record<string, unknown> = {};
  seen.set(value, out);
  const keys = Object.keys(value);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i]!;
    out[k] = detachValue(readOwn(value, k), seen, budget);
  }
  return out;
}

function detachNode(node: DraftNode, seen: Map<object, unknown>, budget: Budget): unknown {
  const existing = seen.get(node.proxy);
  if (existing !== undefined) return existing;

  if (node.collection instanceof MapDraft) {
    const out = new Map<unknown, unknown>();
    seen.set(node.proxy, out);
    for (const [k, v] of (node.proxy as Map<unknown, unknown>).entries()) {
      out.set(detachValue(k, seen, budget), detachValue(v, seen, budget));
    }
    return out;
  }
  if (node.collection instanceof SetDraft) {
    const out = new Set<unknown>();
    seen.set(node.proxy, out);
    for (const v of (node.proxy as Set<unknown>).values()) {
      out.add(detachValue(v, seen, budget));
    }
    return out;
  }
  if (node.array) {
    const out: unknown[] = [];
    seen.set(node.proxy, out);
    const len = arrayLength(node.source);
    for (let i = 0; i < len; i++) {
      const k = String(i);
      const child = node.childAt(i, k);
      out.push(child ? detachNode(child, seen, budget) : detachValue(node.value(k), seen, budget));
    }
    return out;
  }
  const out: Record<string, unknown> = {};
  seen.set(node.proxy, out);
  const keys = Object.keys(node.source);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i]!;
    const child = node.child(k);
    out[k] = child ? detachNode(child, seen, budget) : detachValue(node.value(k), seen, budget);
  }
  return out;
}

/** Return a detached plain snapshot of a live draft's current state (safe for logging or selectors).
 * Never exposes internal mutable copies or engine ownership slots. */
export function current<T>(value: T): T {
  if (!isObject(value)) throw new CowError('DRAFT', 'current() expects a live draft');
  const node = findLiveDraft(value);
  if (!node) throw new CowError('DRAFT', 'current() expects a live draft');
  return detachNode(node, new Map(), node.session.budget) as T;
}

function assertSyncRecipe(recipe: unknown): asserts recipe is (...args: unknown[]) => unknown {
  if (typeof recipe !== 'function' || Object.getPrototypeOf(recipe) === asyncPrototype) {
    throw new CowError('RECIPE', 'Recipe must be a synchronous function');
  }
}

function runImmerProduce(
  store: Store,
  autoFreeze: boolean,
  base: unknown,
  recipe: (...args: unknown[]) => unknown,
  args: unknown[],
  withPatches: boolean,
  patchListener?: ImmerPatchListener,
): { state: unknown; patches: readonly ImmerPatch[]; inversePatches: readonly ImmerPatch[] } {
  assertSyncRecipe(recipe);
  const needPatches = withPatches || patchListener !== undefined;

  // Nested produce(liveDraft, recipe) inside an outer produce:
  if (isObject(base) && isLiveDraft(base)) {
    if (needPatches) throw new CowError('DRAFT', 'Cannot generate patches on an already-active nested draft');
    const returned = recipe(base, ...args);
    const state = returned === nothing ? undefined : returned === undefined ? base : returned;
    return { state, patches: [], inversePatches: [] };
  }

  const budget = new Budget(store.limits, undefined, undefined, autoFreeze);

  // Primitive or null/undefined root state:
  if (!isObject(base)) {
    const returned = recipe(base, ...args);
    let state: unknown;
    if (returned === undefined) state = base;
    else if (returned === nothing) state = undefined;
    else if (isObject(returned)) state = store.importRoot(returned, budget, true);
    else state = importScalar(returned, budget);

    if (!needPatches) return { state, patches: [], inversePatches: [] };
    if (Object.is(base, state)) {
      const empty = Object.freeze([] as ImmerPatch[]);
      patchListener?.(empty, empty);
      return { state, patches: empty, inversePatches: empty };
    }
    const patches = Object.freeze([Object.freeze({ op: 'replace' as const, path: Object.freeze([]), value: state })]);
    const inversePatches = Object.freeze([Object.freeze({ op: 'replace' as const, path: Object.freeze([]), value: base })]);
    patchListener?.(patches, inversePatches);
    return { state, patches, inversePatches };
  }

  if (isAnyDraft(base)) throw new CowError('DRAFT', 'Revoked draft cannot be used as produce base');

  let ownedBase: object;
  let aliases: Map<object, object | null> | undefined;
  let baseMeta = store.getMeta(base);
  if (baseMeta) {
    ownedBase = base;
  } else {
    aliases = new Map<object, object | null>();
    ownedBase = store.importRoot(base, budget, true, aliases);
    baseMeta = store.getMeta(ownedBase)!;
  }

  const runBudget = aliases ? budget.nextPhase() : budget;
  let resultState: unknown;
  let returnedReplacement = false;

  resultState = Session.run(
    store,
    runBudget,
    ownedBase,
    (session) => {
      if (aliases) session.inputAliases = aliases;
      const returned = recipe(session.draft, ...args);
      if (returned === undefined || returned === session.draft) {
        return session.finish(needPatches);
      }
      if (session.isDirty) {
        throw new CowError('RECIPE', 'An Immer producer returned a new value and modified its draft');
      }
      returnedReplacement = true;
      if (returned === nothing) return undefined;
      if (!isObject(returned)) return importScalar(returned, runBudget);
      const childDraft = session.stateOf(returned);
      if (childDraft) return childDraft.base;
      return store.importRoot(returned, runBudget, true);
    },
    true,
    baseMeta,
  );

  if (!needPatches) {
    return { state: resultState, patches: [], inversePatches: [] };
  }

  let patches: readonly ImmerPatch[];
  let inversePatches: readonly ImmerPatch[];
  if (returnedReplacement) {
    if (Object.is(ownedBase, resultState)) {
      patches = Object.freeze([]);
      inversePatches = Object.freeze([]);
    } else {
      patches = Object.freeze([Object.freeze({ op: 'replace' as const, path: Object.freeze([]), value: resultState })]);
      inversePatches = Object.freeze([Object.freeze({ op: 'replace' as const, path: Object.freeze([]), value: ownedBase })]);
    }
  } else {
    patches = diffImmer(ownedBase, resultState, store, runBudget);
    inversePatches = diffImmer(resultState, ownedBase, store, runBudget);
  }
  patchListener?.(patches, inversePatches);
  return { state: resultState, patches, inversePatches };
}

/** Isolated Immer-compatible engine backed by its own scow Store and limits. */
export class Immer {
  readonly #store: Store;
  #autoFreeze: boolean;

  constructor(config?: ImmerConfig) {
    const { autoFreeze = true, ...limitOverrides } = config ?? {};
    if (typeof autoFreeze !== 'boolean') throw new CowError('TYPE', 'autoFreeze must be a boolean');
    this.#store = new Store(getLimits({ ...limitOverrides, autoFreeze }));
    this.#autoFreeze = autoFreeze;
  }

  setAutoFreeze = (value: boolean): void => {
    if (typeof value !== 'boolean') throw new CowError('TYPE', 'autoFreeze must be a boolean');
    this.#autoFreeze = value;
  };

  produce: IProduce = ((baseOrRecipe: unknown, recipeOrDefault?: unknown, patchListener?: ImmerPatchListener): unknown => {
    if (typeof baseOrRecipe === 'function' && typeof recipeOrDefault !== 'function') {
      const recipe = baseOrRecipe as (...args: unknown[]) => unknown;
      assertSyncRecipe(recipe);
      const defaultBase = recipeOrDefault;
      return (base: unknown = defaultBase, ...args: unknown[]) =>
        runImmerProduce(this.#store, this.#autoFreeze, base, recipe, args, false).state;
    }
    return runImmerProduce(
      this.#store,
      this.#autoFreeze,
      baseOrRecipe,
      recipeOrDefault as (...args: unknown[]) => unknown,
      [],
      false,
      patchListener,
    ).state;
  }) as IProduce;

  produceWithPatches: IProduceWithPatches = ((baseOrRecipe: unknown, recipeOrDefault?: unknown): unknown => {
    if (typeof baseOrRecipe === 'function' && typeof recipeOrDefault !== 'function') {
      const recipe = baseOrRecipe as (...args: unknown[]) => unknown;
      assertSyncRecipe(recipe);
      const defaultBase = recipeOrDefault;
      return (base: unknown = defaultBase, ...args: unknown[]) => {
        const res = runImmerProduce(this.#store, this.#autoFreeze, base, recipe, args, true);
        return [res.state, res.patches, res.inversePatches];
      };
    }
    const res = runImmerProduce(this.#store, this.#autoFreeze, baseOrRecipe, recipeOrDefault as (...args: unknown[]) => unknown, [], true);
    return [res.state, res.patches, res.inversePatches];
  }) as IProduceWithPatches;

  applyPatches = <T>(base: T, patches: readonly ImmerPatch[], options?: ImmerApplyOptions): T =>
    applyImmerPatches(this.#store, base, patches, options, this.#autoFreeze);
}

export interface IProduce {
  // Curried form without default base: produce((draft: Draft<State>, ...args) => ...)
  <D, Args extends unknown[] = []>(
    recipe: (draft: D, ...args: Args) => ValidRecipeReturnType<D>,
  ): (base: DeepReadonly<D>, ...args: Args) => D;
  // Curried form with default base, 0 extra args: produce(recipe, defaultBase)
  <Base>(recipe: (draft: Draft<Base>) => ValidRecipeReturnType<Base>, defaultBase: Base): (base?: Base) => Base;
  // Curried form with default base and extra args (e.g. Redux reducer)
  <Base, Args extends [unknown, ...unknown[]]>(
    recipe: (draft: Draft<Base>, ...args: Args) => ValidRecipeReturnType<Base>,
    defaultBase: Base,
  ): (base: Base | undefined, ...args: Args) => Base;
  // Direct form returning nothing -> undefined
  <Base>(base: Base, recipe: (draft: Draft<Base>) => Nothing, patchListener?: ImmerPatchListener): undefined;
  // Direct form mutating draft (returns void / undefined) -> Base
  <Base>(base: Base, recipe: (draft: Draft<Base>) => void | undefined, patchListener?: ImmerPatchListener): Base;
  // Direct form returning replacement value -> Return
  <Base, Return>(
    base: Base,
    recipe: (draft: Draft<Base>) => Return,
    patchListener?: ImmerPatchListener,
  ): Return extends Nothing ? undefined : Return extends void | undefined ? Base : Return;
}

export interface IProduceWithPatches {
  // Curried form without default base
  <D, Args extends unknown[] = []>(
    recipe: (draft: D, ...args: Args) => ValidRecipeReturnType<D>,
  ): (base: DeepReadonly<D>, ...args: Args) => readonly [D, readonly ImmerPatch[], readonly ImmerPatch[]];
  // Curried form with default base, 0 extra args
  <Base>(
    recipe: (draft: Draft<Base>) => ValidRecipeReturnType<Base>,
    defaultBase: Base,
  ): (base?: Base) => readonly [Base, readonly ImmerPatch[], readonly ImmerPatch[]];
  // Curried form with default base and extra args
  <Base, Args extends [unknown, ...unknown[]]>(
    recipe: (draft: Draft<Base>, ...args: Args) => ValidRecipeReturnType<Base>,
    defaultBase: Base,
  ): (base: Base | undefined, ...args: Args) => readonly [Base, readonly ImmerPatch[], readonly ImmerPatch[]];
  // Direct form returning nothing
  <Base>(base: Base, recipe: (draft: Draft<Base>) => Nothing): readonly [undefined, readonly ImmerPatch[], readonly ImmerPatch[]];
  // Direct form mutating draft
  <Base>(base: Base, recipe: (draft: Draft<Base>) => void | undefined): readonly [Base, readonly ImmerPatch[], readonly ImmerPatch[]];
  // Direct form returning replacement value
  <Base, Return>(
    base: Base,
    recipe: (draft: Draft<Base>) => Return,
  ): readonly [
    Return extends Nothing ? undefined : Return extends void | undefined ? Base : Return,
    readonly ImmerPatch[],
    readonly ImmerPatch[],
  ];
}

/** Produce the next immutable state using an Immer-compatible recipe.
 * Shares `@comfortoflogic/scow`'s default ownership store so snapshots interoperate
 * seamlessly between `@comfortoflogic/scow` and `@comfortoflogic/scow/immer`. */
export const produce: IProduce = ((baseOrRecipe: unknown, recipeOrDefault?: unknown, patchListener?: ImmerPatchListener): unknown => {
  if (typeof baseOrRecipe === 'function' && typeof recipeOrDefault !== 'function') {
    const recipe = baseOrRecipe as (...args: unknown[]) => unknown;
    assertSyncRecipe(recipe);
    const defaultBase = recipeOrDefault;
    return (base: unknown = defaultBase, ...args: unknown[]) =>
      runImmerProduce(defaultStore, defaultAutoFreeze, base, recipe, args, false).state;
  }
  return runImmerProduce(
    defaultStore,
    defaultAutoFreeze,
    baseOrRecipe,
    recipeOrDefault as (...args: unknown[]) => unknown,
    [],
    false,
    patchListener,
  ).state;
}) as IProduce;

/** Produce `[nextState, patches, inversePatches]` in Immer's tuple & patch format. */
export const produceWithPatches: IProduceWithPatches = ((baseOrRecipe: unknown, recipeOrDefault?: unknown): unknown => {
  if (typeof baseOrRecipe === 'function' && typeof recipeOrDefault !== 'function') {
    const recipe = baseOrRecipe as (...args: unknown[]) => unknown;
    assertSyncRecipe(recipe);
    const defaultBase = recipeOrDefault;
    return (base: unknown = defaultBase, ...args: unknown[]) => {
      const res = runImmerProduce(defaultStore, defaultAutoFreeze, base, recipe, args, true);
      return [res.state, res.patches, res.inversePatches];
    };
  }
  const res = runImmerProduce(defaultStore, defaultAutoFreeze, baseOrRecipe, recipeOrDefault as (...args: unknown[]) => unknown, [], true);
  return [res.state, res.patches, res.inversePatches];
}) as IProduceWithPatches;

/** Apply Immer-format `{ op: 'add' | 'replace' | 'remove', path, value }` patches atomically.
 * Also supports optional scow `{ authorize, schema, signal, autoFreeze }` options. */
export function applyPatches<T>(base: T, patches: readonly ImmerPatch[], options?: ImmerApplyOptions): T {
  return applyImmerPatches(defaultStore, base, patches, options, defaultAutoFreeze);
}

export default produce;
