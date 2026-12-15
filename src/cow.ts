import type { ImmutableMap, ImmutableSet } from './collections.js';
import type { PersistentVector } from './vector.js';
import type { PagedSequence } from './paged.js';
import type { Value } from './types.js';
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
  ReplacementCheck,
  Snapshot,
} from './types.js';
export interface Cow {
  readonly limits: Readonly<Limits>;
  createImmutableMap(options?: OperationOptions): ImmutableMap;
  createImmutableSet(options?: OperationOptions): ImmutableSet;
  createPersistentVector(values: readonly Value[], options?: OperationOptions): PersistentVector;
  createPagedSequence(input: readonly Value[], options?: OperationOptions): PagedSequence;
  snapshot<T extends object>(input: CheckedInput<T>, options?: OperationOptions): Snapshot<T>;
  /** Replace the complete owned base and return its forward and inverse change. */
  replaceRoot<T extends object, Input extends object = object & DeepReadonly<T>>(
    base: Snapshot<T>,
    replacement: object & NoInfer<DeepReadonly<T>> & ReplacementCheck<Input>,
    options?: OperationOptions,
  ): Change<T>;
  isSnapshot(input: unknown, options?: OperationOptions): boolean;
  /** Forward operations between two owned snapshots. Replay preserves values and key order. */
  diff<A extends object, B extends object>(previous: Snapshot<A>, next: Snapshot<B>, options?: OperationOptions): readonly Patch[];
  /** Admit an independent snapshot and recover references to equivalent old containers. */
  reconcile<T extends object>(previous: Snapshot<object>, incoming: CheckedInput<T>, options?: ReconcileOptions): Snapshot<T>;
  produce<T extends object>(base: Snapshot<T>, recipe: (draft: Draft<T>) => void | undefined, options?: OperationOptions): Snapshot<T>;
  produceWithPatches<T extends object>(
    base: Snapshot<T>,
    recipe: (draft: Draft<T>) => void | undefined,
    options?: OperationOptions,
  ): Change<T>;
  applyPatches<T extends object>(base: Snapshot<T>, input: unknown, options?: ApplyOptions): Snapshot<T>;
  /** Convenience: admit ordinary input once, or reuse an owned snapshot. */
  create<T extends object>(input: CreateInput<T>, recipe: (draft: Draft<T>) => void | undefined, options?: OperationOptions): Snapshot<T>;
}
