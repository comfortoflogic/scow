import { Budget, assertArrayLength, type Data, type Store } from './data.js';
import { at, collapse, concat, cut, heightFits, fromValues, replace, type Context, type Tree } from './vector-tree.js';
import { CowError, type OperationOptions, type Value } from './types.js';

export interface VectorEditor {
  set(index: number, value: Value): void;
}
export interface PersistentVector {
  readonly length: number;
  get(index: number, options?: OperationOptions): Value;
  set(index: number, value: Value, options?: OperationOptions): PersistentVector;
  slice(start: number, stop: number, options?: OperationOptions): PersistentVector;
  concat(other: PersistentVector, options?: OperationOptions): PersistentVector;
  splice(start: number, count: number, values: readonly Value[], options?: OperationOptions): PersistentVector;
  withMutations(recipe: (edit: VectorEditor) => void | undefined, options?: OperationOptions): PersistentVector;
  toArray(options?: OperationOptions): readonly Value[];
}
function position(value: number, max: number): void {
  if (!Number.isSafeInteger(value) || Object.is(value, -0) || value < 0 || value > max)
    throw new RangeError('Vector position out of range');
}
function context(store: Store, options?: OperationOptions): Context {
  const budget = new Budget(store.limits, options?.signal, undefined, options?.autoFreeze);
  budget.allocation?.reserve(5);
  return { store, budget, owner: {} };
}
function admit(values: readonly Value[], ctx: Context): readonly Data[] {
  if (!Array.isArray(values)) throw new CowError('TYPE', 'Expected a dense array of vector elements');
  return ctx.store.importRoot(values, ctx.budget) as readonly Data[];
}
function check(root: Tree | undefined, ctx: Context): void {
  ctx.budget.check();
  if (!root) return;
  const { limits } = ctx.store;
  assertArrayLength(root.length, limits);
  if (!heightFits(root)) throw new CowError('LIMIT', 'Vector tree exceeds height bound');
  if (root.meta.units > limits.maxStringUnits || root.meta.nodes > limits.maxNodes || root.meta.depth > limits.maxDepth) {
    throw new CowError('LIMIT', 'Vector size/depth limit exceeded');
  }
}
function portion(root: Tree | undefined, a: number, b: number, ctx: Context): Tree | undefined {
  return root && a < b ? collapse(cut(root, a, b, ctx)) : undefined;
}
const asyncPrototype = Object.getPrototypeOf(async function () {});
class Vector implements PersistentVector {
  readonly #store: Store;
  readonly #root: Tree | undefined;
  constructor(ctx: Context, root: Tree | undefined) {
    check(root, ctx);
    ctx.budget.allocation?.reserve(1);
    this.#store = ctx.store;
    this.#root = root;
    Object.freeze(this);
  }
  get length(): number {
    return this.#root?.length ?? 0;
  }
  #publish(root: Tree | undefined, ctx: Context): Vector {
    ctx.budget.check();
    return root === this.#root ? this : new Vector(ctx, root);
  }
  get(index: number, options?: OperationOptions): Value {
    const budget = new Budget(this.#store.limits, options?.signal, undefined, options?.autoFreeze);
    position(index, this.length - 1);
    return at(this.#root!, index, budget) as Value;
  }
  set(index: number, value: Value, options?: OperationOptions): Vector {
    const ctx = context(this.#store, options);
    position(index, this.length - 1);
    return this.#publish(replace(this.#root!, index, this.#store.import(value, ctx.budget), ctx), ctx);
  }
  slice(start: number, stop: number, options?: OperationOptions): Vector {
    const ctx = context(this.#store, options);
    position(start, this.length);
    position(stop, this.length);
    return this.#publish(portion(this.#root, start, stop, ctx), ctx);
  }
  concat(other: PersistentVector, options?: OperationOptions): Vector {
    const ctx = context(this.#store, options);
    if (!(other instanceof Vector) || !(#root in other) || other.#store !== this.#store)
      throw new CowError('OWNERSHIP', 'Expected a vector from this engine');
    assertArrayLength(this.length + other.length, this.#store.limits);
    return this.#publish(concat(this.#root, other.#root, ctx), ctx);
  }
  splice(start: number, count: number, values: readonly Value[], options?: OperationOptions): Vector {
    const ctx = context(this.#store, options);
    position(start, this.length);
    position(count, this.length - start);
    const items = admit(values, ctx);
    assertArrayLength(this.length - count + items.length, this.#store.limits);
    if (!count && !items.length) return this;
    const prefix = portion(this.#root, 0, start, ctx),
      suffix = portion(this.#root, start + count, this.length, ctx);
    return this.#publish(concat(concat(prefix, fromValues(items, ctx), ctx), suffix, ctx), ctx);
  }
  withMutations(recipe: (edit: VectorEditor) => void | undefined, options?: OperationOptions): Vector {
    const ctx = context(this.#store, options);
    if (typeof recipe !== 'function' || Object.getPrototypeOf(recipe) === asyncPrototype)
      throw new CowError('RECIPE', 'Expected synchronous vector recipe');
    let root = this.#root,
      busy = false,
      failed = false,
      failure: unknown;
    // A revocable editor releases the transaction closure when it closes.
    // The captured method itself must also reject calls after revocation.
    let live = true;
    const set = (index: number, value: Value) => {
      if (!live || busy) throw new CowError('DRAFT', 'Closed or reentrant vector editor');
      ctx.budget.check();
      if (failed) throw failure;
      busy = true;
      try {
        position(index, this.length - 1);
        root = replace(root!, index, this.#store.import(value, ctx.budget), ctx);
        check(root, ctx);
      } catch (error) {
        failed = true;
        failure = error;
        throw error;
      } finally {
        busy = false;
      }
    };
    ctx.budget.allocation?.reserve(2);
    try {
      if (recipe(Object.freeze({ set })) !== undefined) throw new CowError('RECIPE', 'Vector recipe must return undefined');
      if (failed) throw failure;
      return this.#publish(root, ctx);
    } finally {
      live = false;
      root = undefined;
      ctx.budget.check();
    }
  }
  toArray(options?: OperationOptions): readonly Value[] {
    const ctx = context(this.#store, options);
    ctx.budget.allocation?.reserve(1 + this.length);
    const values: Value[] = [];
    // A single leaf-order walk avoids restarting at the root for every item.
    function append(node: Tree): void {
      ctx.budget.spend();
      if (node.children) {
        for (const child of node.children) append(child);
      } else {
        ctx.budget.spend(node.length);
        for (const v of node.values) values.push(v as Value);
      }
    }
    if (this.#root) append(this.#root);
    return ctx.budget.autoFreeze ? Object.freeze(values) : values;
  }
}
export function vectorInput(store: Store, values: readonly Value[], options?: OperationOptions): PersistentVector {
  const ctx = context(store, options);
  return new Vector(ctx, fromValues(admit(values, ctx), ctx));
}
