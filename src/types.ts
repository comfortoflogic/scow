export type Scalar = null | undefined | boolean | number | string;
export type Value = Scalar | readonly Value[] | { readonly [key: string]: Value };
export type Key = string | number;
export type Path = readonly Key[];
export type DeepReadonly<T> =
  T extends ReadonlyMap<infer K, infer V>
    ? ReadonlyMap<DeepReadonly<K>, DeepReadonly<V>>
    : T extends ReadonlySet<infer E>
      ? ReadonlySet<DeepReadonly<E>>
      : T extends object
        ? { readonly [K in keyof T]: ReadonlyField<T[K]> }
        : T;
// Value already has readonly children, including recursive arrays and records.
type ReadonlyField<T> = [T, Value] extends [Value, T] ? T : DeepReadonly<T>;
export type Draft<T> =
  T extends ReadonlyMap<infer K, infer V>
    ? Map<DeepReadonly<K>, Draft<V>>
    : T extends ReadonlySet<infer E>
      ? Set<Draft<E>>
      : T extends object
        ? { -readonly [K in keyof T]: Draft<T[K]> }
        : T;
declare const snapshotBrand: unique symbol;
/** Type-level brand only. Actual ownership is checked in a private WeakMap. */
export type Snapshot<T extends object> = DeepReadonly<T> & { readonly [snapshotBrand]: T };
// Tuples expose positions as decimal string keys. Admission checks the actual
// array length and descriptors, which cannot be inferred from these keys.
type IndexString = '0' | (`${1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9}${string}` & `${bigint}`);
// Project a declared model onto the shapes admission can accept. Mapping known
// fields preserves interfaces without an index signature and terminates lazily
// for recursive records. Unknown fields still undergo the full runtime check.
type DataShape<T, Sets extends boolean = false> =
  T extends ReadonlyMap<infer K, infer V>
    ? Sets extends true
      ? ReadonlyMap<DataField<K, Sets>, DataField<V, Sets>>
      : never
    : T extends ReadonlySet<infer E>
      ? Sets extends true
        ? ReadonlySet<DataField<E, Sets>>
        : never
      : T extends Scalar
        ? T
        : T extends symbol | bigint | Function
          ? never
          : T extends { readonly [snapshotBrand]: object }
            ? T
            : T extends readonly unknown[]
              ? Exclude<keyof T, keyof unknown[] | IndexString> extends never
                ? { [K in keyof T]: DataField<T[K], Sets> }
                : never
              : T extends object
                ? { [K in keyof T]: K extends symbol | '__proto__' | 'prototype' | 'constructor' ? never : DataField<T[K], Sets> }
                : T;
// Value can contain itself. Its full union already describes admissible data,
// so checking a Value[] can stop at the element instead of expanding forever.
type DataField<T, Sets extends boolean> = [T, Value] extends [Value, T] ? T : DataShape<T, Sets>;
// Infer T from the input itself before checking it. Inferring from the
// projection as well could widen the candidate and hide an unsupported field.
export type CheckedInput<T extends object> = T & NoInfer<DataShape<T>>;
export type CreateInput<T extends object> = T & NoInfer<DataShape<T, true>>;
// The bare T in the never branch lets TypeScript infer the replacement.
// Returning unknown for a valid candidate leaves the base model in charge of
// checking object literals for misspelled fields. Returning never rejects it.
export type ReplacementCheck<T extends object> = [T] extends [never] ? T : [T] extends [DataShape<T>] ? unknown : never;
export type Patch =
  | {
      readonly op: 'mapSplice';
      readonly path: Path;
      readonly index: number;
      readonly deleteCount: number;
      readonly items: readonly Value[];
      readonly sets?: readonly Path[];
      readonly maps?: readonly Path[];
    }
  | {
      readonly op: 'replaceRoot';
      readonly sets?: readonly Path[];
      readonly maps?: readonly Path[];
      readonly path: readonly [];
      readonly value: Exclude<Value, Scalar>;
    }
  | { readonly op: 'set'; readonly sets?: readonly Path[]; readonly maps?: readonly Path[]; readonly path: Path; readonly value: Value }
  | { readonly op: 'remove'; readonly path: Path }
  | {
      readonly op: 'splice';
      readonly sets?: readonly Path[];
      readonly maps?: readonly Path[];
      readonly path: Path;
      readonly index: number;
      readonly deleteCount: number;
      readonly items: readonly Value[];
    };
/** Structural portion of Standard Schema v1 consumed by patch replay. Callers
 * can pass a vendor schema directly, including one whose return type allows a promise. */
export interface StandardSchemaV1<Input = unknown, Output = Input> {
  readonly '~standard': {
    readonly version: 1;
    readonly vendor: string;
    readonly types?: { readonly input: Input; readonly output: Output } | undefined;
    readonly validate: (
      input: unknown,
      options?: { readonly libraryOptions?: Record<string, unknown> | undefined },
    ) => SchemaResult<Output> | Promise<SchemaResult<Output>>;
  };
}
export interface SchemaIssue {
  readonly message: string;
  readonly path?: readonly (PropertyKey | { readonly key: PropertyKey })[] | undefined;
}
type SchemaResult<Output> = { readonly value: Output; readonly issues?: undefined } | { readonly issues: readonly SchemaIssue[] };
export interface OperationOptions {
  /** Compatible with AbortSignal without requiring DOM types or a host constructor. */
  readonly signal?: { readonly aborted: boolean } | undefined;
  /** Freeze published snapshot containers for this call. Defaults to the engine setting (false). */
  readonly autoFreeze?: boolean | undefined;
}
export interface ReconcileOptions extends OperationOptions {
  /** Match array elements by an own scalar field. Use [] for a root array. */
  readonly arrayKeys?: readonly { readonly path: Path; readonly field: string }[] | undefined;
  /** Synchronously validate the complete frozen result, including a no-op. */
  readonly schema?: StandardSchemaV1 | undefined;
}
export interface ApplyOptions extends OperationOptions {
  /** After the entire batch is admitted, authorize each frozen operation before applying it. */
  readonly authorize?: (patch: Patch) => boolean;
  /** Trusted synchronous check of the final frozen root, including for empty batches. */
  readonly schema?: StandardSchemaV1 | undefined;
}
export interface Change<T extends object> {
  readonly state: Snapshot<T>;
  readonly patches: readonly Patch[];
  readonly inversePatches: readonly Patch[];
}
export interface Limits {
  /** Maximum number of values, counting repeated DAG occurrences. */
  readonly maxNodes: number;
  /** Maximum container nesting depth (a root container has depth one). */
  readonly maxDepth: number;
  readonly maxObjectKeys: number;
  readonly maxArrayLength: number;
  /** Maximum UTF-16 code units in one string value or record name. Array positions use maxArrayLength. */
  readonly maxStringLength: number;
  /** Total UTF-16 code units in record names and string values, counting occurrences. */
  readonly maxStringUnits: number;
  /** Logical work units per call, not a CPU/time/heap quota. */
  readonly maxOperations: number;
  /** Cumulative library allocation slots per public call. Omit for unlimited. */
  readonly maxAllocationSlots?: number;
  /** Maximum patch count per batch or generated direction. */
  readonly maxPatches: number;
  /** Freeze published snapshot containers by default. Defaults to false. */
  readonly autoFreeze?: boolean;
}
export type ErrorCode =
  | 'TYPE'
  | 'KEY'
  | 'LIMIT'
  | 'CANCELLED'
  | 'CYCLE'
  | 'DRAFT'
  | 'PATCH'
  | 'OWNERSHIP'
  | 'RECIPE'
  | 'AUTHORIZATION'
  | 'SCHEMA';
export class CowError extends Error {
  readonly code: ErrorCode;
  /** Original vendor issues, including paths, when the schema reports failure. */
  readonly issues?: readonly SchemaIssue[];
  constructor(code: ErrorCode, message: string, issues?: readonly SchemaIssue[]) {
    super(message);
    this.name = 'CowError';
    this.code = code;
    if (issues !== undefined) this.issues = issues;
  }
}
