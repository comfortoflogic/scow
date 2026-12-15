import type { Draft, OperationOptions, Snapshot, Value } from './types.js';
import type { CollectionKey } from './collection-store.js';
export interface MapEditor {
  set(key: CollectionKey, value: Value): void;
  delete(key: CollectionKey): void;
}
export interface SetEditor {
  add(member: CollectionKey): void;
  delete(member: CollectionKey): void;
}
export interface ImmutableMap extends Iterable<readonly [CollectionKey, Value]> {
  readonly size: number;
  has(key: CollectionKey, options?: OperationOptions): boolean;
  get(key: CollectionKey, options?: OperationOptions): Value;
  set(key: CollectionKey, value: Value, options?: OperationOptions): ImmutableMap;
  delete(key: CollectionKey, options?: OperationOptions): ImmutableMap;
  withMutations(recipe: (edit: MapEditor) => void | undefined, options?: OperationOptions): ImmutableMap;
}
export interface ImmutableSet extends Iterable<CollectionKey> {
  keys(): IterableIterator<CollectionKey>;
  values(): IterableIterator<CollectionKey>;
  entries(): IterableIterator<readonly [CollectionKey, CollectionKey]>;
  forEach(callback: (value: CollectionKey, key: CollectionKey, set: ImmutableSet) => void, thisArg?: unknown): void;
  /** Edit an owned object at its current position. Missing or unchanged members preserve the version. */
  updateMember<T extends object>(
    member: Snapshot<T>,
    recipe: (draft: Draft<T>) => void | undefined,
    options?: OperationOptions,
  ): ImmutableSet;
  readonly size: number;
  has(member: CollectionKey, options?: OperationOptions): boolean;
  add(member: CollectionKey, options?: OperationOptions): ImmutableSet;
  delete(member: CollectionKey, options?: OperationOptions): ImmutableSet;
  withMutations(recipe: (edit: SetEditor) => void | undefined, options?: OperationOptions): ImmutableSet;
}
