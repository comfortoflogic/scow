import { createInput } from './create-input.js';
import type { Cow } from './cow.js';
export type { Cow } from './cow.js';
import { checkSignal, resolveAutoFreeze } from './budget.js';
import { pageInput } from './paged.js';
import type { Value } from './types.js';
export type { PagedChange, PagedSequence } from './paged.js';
import { Budget, getLimits, isObject, Store, type Meta } from './data.js';
import { Session } from './session.js';
import { runRecipe } from './recipe.js';
import { defaultStore } from './default-store.js';
import { applyBatch, rootPatch } from './patch.js';
import { diff as diffValues } from './diff.js';
import { validateSnapshot } from './schema.js';
import { reconcileInput } from './reconcile.js';
import { keyRules } from './entity-keys.js';
import { emptyCollection } from './collections.js';
import { vectorInput } from './vector.js';
export type { PersistentVector, VectorEditor } from './vector.js';
export type { CollectionKey, ImmutableMap, ImmutableSet, MapEditor, SetEditor } from './collections.js';
import { CowError } from './types.js';
import type {
  ApplyOptions,
  Change,
  CheckedInput,
  CreateInput,
  DeepReadonly,
  Draft,
  Limits,
  OperationOptions,
  Patch,
  ReconcileOptions,
  Snapshot,
} from './types.js';
export { CowError } from './types.js';
export type {
  ApplyOptions,
  Change,
  DeepReadonly,
  Draft,
  ErrorCode,
  Key,
  Limits,
  OperationOptions,
  Patch,
  Path,
  ReconcileOptions,
  Scalar,
  SchemaIssue,
  Snapshot,
  StandardSchemaV1,
  Value,
} from './types.js';

export function createCow(overrides?: Partial<Limits>): Cow {
  return makeCow(new Store(getLimits(overrides)));
}
function makeCow(store: Store): Cow {
  const limits = store.limits;
  const requireOwned = (v: unknown): object => {
    if (!isObject(v) || !store.has(v)) throw new CowError('OWNERSHIP', 'Expected snapshot from this engine');
    return v;
  };
  const requireOwnedMeta = (v: unknown): Meta => {
    const meta = isObject(v) ? store.getMeta(v) : undefined;
    if (!meta) throw new CowError('OWNERSHIP', 'Expected snapshot from this engine');
    return meta;
  };
  const snapshot = <T extends object>(budget: Budget, input: CheckedInput<T>): Snapshot<T> =>
    store.importRoot(input, budget) as Snapshot<T>;
  type Recipe<T extends object> = (draft: Draft<T>) => void | undefined;
  const produce = <T extends object>(budget: Budget, base: Snapshot<T>, recipe: Recipe<T>): Snapshot<T> => {
    const baseMeta = requireOwnedMeta(base);
    return Session.runRecipe<T>(store, budget, base, recipe, !!baseMeta.collections, baseMeta);
  };
  const change = <T extends object>(budget: Budget, base: Snapshot<T>, recipe: Recipe<T>): Change<T> => {
    const baseMeta = requireOwnedMeta(base);
    return Session.run(
      store,
      budget,
      base,
      (session) => {
        const state = runRecipe<T>(session, recipe, true);
        const patches = diffValues(base, state, store, budget, session.verifiedShifts, session.verifiedFields, session.setAppends);
        const inversePatches = diffValues(state, base, store, budget, session.verifiedShifts, session.verifiedFields, session.setAppends);
        budget.allocation?.reserve(4);
        return Object.freeze({ state, patches, inversePatches });
      },
      !!baseMeta.collections,
      baseMeta,
    );
  };
  const replay = <T extends object>(
    budget: Budget,
    base: Snapshot<T>,
    input: unknown,
    options?: ApplyOptions,
    checkLayout?: (state: Snapshot<T>) => void,
  ): Snapshot<T> => {
    const baseMeta = requireOwnedMeta(base);
    return Session.run(
      store,
      budget,
      base,
      (session) => {
        const schema = options?.schema;
        applyBatch(session, store, input, budget, options);
        const state = session.finish() as Snapshot<T>;
        checkLayout?.(state);
        if (schema !== undefined) validateSnapshot(schema, state, store, budget);
        return state;
      },
      checkLayout === undefined,
      baseMeta,
    );
  };
  // Only internal phases can receive a caller's budget. A recipe calling a
  // public method always starts an independent operation on the same store.
  const pages = { limits, snapshot, produce, change, replay };
  return Object.freeze({
    limits,
    createImmutableMap(options?: OperationOptions) {
      return emptyCollection(store, false, options);
    },
    createImmutableSet(options?: OperationOptions) {
      return emptyCollection(store, true, options);
    },
    createPersistentVector(values: readonly Value[], options?: OperationOptions) {
      return vectorInput(store, values, options);
    },
    snapshot<T extends object>(input: CheckedInput<T>, options?: OperationOptions) {
      return snapshot<T>(new Budget(limits, options?.signal, undefined, options?.autoFreeze), input);
    },
    createPagedSequence(input: readonly Value[], options?: OperationOptions) {
      return pageInput(pages, input, options);
    },
    replaceRoot<T extends object>(
      base: Snapshot<T>,
      replacement: object & NoInfer<DeepReadonly<T>>,
      options?: OperationOptions,
    ): Change<T> {
      const budget = new Budget(limits, options?.signal, undefined, options?.autoFreeze);
      const old = requireOwned(base);
      const state = store.importRoot(replacement, budget) as Snapshot<T>;
      // An identical owned root follows the ordinary no-change patch contract.
      // A distinct replacement records exactly one operation per direction,
      // within the minimum allowed maxPatches of one.
      budget.allocation?.reserve(state === old ? 6 : 8); // Change record and both patch lists.
      if (state === old) return Object.freeze({ state, patches: Object.freeze([]), inversePatches: Object.freeze([]) });
      budget.spend(2);
      return Object.freeze({
        state,
        patches: Object.freeze([rootPatch(state, budget, store)]),
        inversePatches: Object.freeze([rootPatch(old, budget, store)]),
      });
    },
    isSnapshot(input: unknown, options?: OperationOptions): boolean {
      checkSignal(options?.signal);
      resolveAutoFreeze(limits, options?.autoFreeze);
      return isObject(input) && store.has(input);
    },
    reconcile<T extends object>(previous: Snapshot<object>, incoming: CheckedInput<T>, options?: ReconcileOptions): Snapshot<T> {
      const budget = new Budget(limits, options?.signal, undefined, options?.autoFreeze);
      try {
        const old = requireOwned(previous);
        if (store.info(old, budget).collections) throw new CowError('TYPE', 'Reconciliation requires plain snapshots');
        const rules = keyRules(options?.arrayKeys, budget);
        const state = reconcileInput(old, incoming, store, budget, rules);
        if (options?.schema !== undefined) validateSnapshot(options.schema, state, store, budget);
        return state as Snapshot<T>;
      } finally {
        budget.check();
      }
    },
    diff<A extends object, B extends object>(previous: Snapshot<A>, next: Snapshot<B>, options?: OperationOptions): readonly Patch[] {
      const budget = new Budget(limits, options?.signal, undefined, options?.autoFreeze);
      const a = requireOwned(previous),
        b = requireOwned(next);
      if (Array.isArray(a) === Array.isArray(b)) return diffValues(a, b, store, budget);
      budget.spend();
      budget.allocation?.reserve(2);
      return Object.freeze([rootPatch(b, budget, store)]);
    },
    produce<T extends object>(base: Snapshot<T>, recipe: Recipe<T>, options?: OperationOptions) {
      const budget = options === undefined ? new Budget(limits) : new Budget(limits, options.signal, undefined, options.autoFreeze);
      return produce<T>(budget, base, recipe);
    },
    produceWithPatches<T extends object>(
      base: Snapshot<T>,
      recipe: (draft: Draft<T>) => void | undefined,
      options?: OperationOptions,
    ): Change<T> {
      return change<T>(new Budget(limits, options?.signal, undefined, options?.autoFreeze), base, recipe);
    },
    applyPatches<T extends object>(base: Snapshot<T>, input: unknown, options?: ApplyOptions): Snapshot<T> {
      return replay<T>(new Budget(limits, options?.signal, undefined, options?.autoFreeze), base, input, options);
    },
    create<T extends object>(
      input: CreateInput<T>,
      recipe: (draft: Draft<T>) => void | undefined,
      options?: OperationOptions,
    ): Snapshot<T> {
      return createInput<T>(store, input, recipe, options);
    },
  });
}
const defaultCow = makeCow(defaultStore);
export const {
  snapshot,
  diff,
  reconcile,
  replaceRoot,
  produce,
  produceWithPatches,
  applyPatches,
  create,
  isSnapshot,
  createPagedSequence,
} = defaultCow;
export const { createImmutableMap, createImmutableSet, createPersistentVector } = defaultCow;
