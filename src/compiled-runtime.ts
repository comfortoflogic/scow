import { defaultStore as store } from './default-store.js';
import {
  Budget,
  addMeta,
  assertArrayLength,
  emptyMeta,
  indexOf,
  isObject,
  own,
  put,
  readOwn,
  safeKey,
  scalarMeta,
  shallow,
} from './data.js';
import { runRecipe } from './recipe.js';
import { changedFieldMeta } from './share-field.js';
import { shiftArray } from './compiled-shift.js';
import { getGroup, isPlan } from './compiled-plan.js';
import { applyFields, shapeMismatch } from './compiled-fields.js';
export { preparePlan } from './compiled-plan.js';
import { Session } from './session.js';
import { CowError, type Draft, type OperationOptions, type Scalar, type Snapshot } from './types.js';

/** The plugin emits only static own-field paths and literal operands. This
 * interface is separate from produce: arbitrary recipes are never memoized. */
export interface Instruction {
  readonly op: 'set' | 'delete' | 'push' | 'pop' | 'increment' | 'shift';
  readonly path: readonly string[];
  readonly value?: Scalar;
}
export interface Plan {
  readonly test?: readonly string[];
  readonly yes: Step;
  readonly no?: Step;
}
export type Step = Instruction | { readonly op: 'batch'; readonly writes: readonly Instruction[] };
const mismatch = Symbol();
function child(base: object, key: string, budget: Budget): unknown {
  budget.spend();
  safeKey(key, budget.limits);
  if (!own(base, key)) return mismatch;
  if (Array.isArray(base) && indexOf(key) === undefined) return mismatch;
  return readOwn(base, key);
}
function publish(out: object, budget: Budget): object {
  const keys = Object.keys(out);
  const meta = emptyMeta(budget);
  meta.arity = keys.length;
  budget.spend(keys.length);
  for (const key of keys) addMeta(meta, store.info(readOwn(out, key), budget), Array.isArray(out) ? 0 : key.length, store.limits);
  return store.finish(out, meta, budget);
}
/** Only complete canonical native containers reach this function. On a
 * receiver mismatch return the sentinel before publishing any ancestor.
 * The recorded path can visit one occurrence of an aliased node independently. */
function apply(base: object, op: Instruction, at: number, budget: Budget): object | typeof mismatch {
  budget.spend();
  const info = store.info(base, budget);
  const arity = info.arity;
  if (at === op.path.length) {
    if (!Array.isArray(base)) return mismatch;
    if (op.op === 'shift') return shiftArray(base, info, budget);
    if (op.op !== 'push' && op.op !== 'pop') return mismatch;
    if (op.op === 'pop' && !arity) return base;
    if (op.op === 'push') {
      assertArrayLength(arity + 1, store.limits);
      scalarMeta(op.value, budget);
    }
    const out = shallow(base, budget, arity) as unknown[];
    if (op.op === 'push') put(out, String(arity), op.value, budget);
    else out.pop();
    return publish(out, budget);
  }
  const key = op.path[at]!;
  const old = child(base, key, budget);
  const leaf = at + 1 === op.path.length && (op.op === 'set' || op.op === 'delete' || op.op === 'increment');
  if (leaf && op.op === 'delete') {
    if (Array.isArray(base)) return mismatch;
    if (old === mismatch) return base;
    const out = shallow(base, budget, arity);
    Reflect.deleteProperty(out, key);
    return publish(out, budget);
  }
  let value: unknown;
  if (leaf && op.op === 'increment') {
    // Admission guarantees finite numbers. Leave coercion and missing fields
    // to the original recipe before copying any part of this path.
    if (typeof old !== 'number') return mismatch;
    value = old + 1;
  } else if (leaf) {
    scalarMeta(op.value, budget);
    if (old === mismatch) {
      // Array length and non-index writes have specialized runtime rules.
      if (Array.isArray(base) || arity >= store.limits.maxObjectKeys) return mismatch;
    }
    value = op.value;
  } else {
    if (!isObject(old)) return mismatch;
    value = apply(old, op, at + 1, budget);
    if (value === mismatch) return mismatch;
  }
  if (Object.is(old, value)) return base;
  let out: object;
  if ((!leaf || at > 0) && arity === 1 && old !== mismatch && !Array.isArray(base)) {
    // Only a nested edit reaches this branch: the operation descends from
    // this record or reached it from a parent. Clear the fresh record's
    // prototype before publication and keep the logical copy charge.
    budget.allocation?.reserve(2);
    budget.spend(2);
    out = Object.setPrototypeOf({ [key]: value }, null);
  } else {
    out = shallow(base, budget, arity);
    put(out, key, value, budget);
  }
  const meta = old === mismatch ? undefined : changedFieldMeta(store.info(base, budget), old, value, store, budget);
  return meta ? store.finish(out, meta, budget) : publish(out, budget);
}

/** Compiler output supplies the original inline function solely for fallback.
 * Root ownership, scalar admission, result limits and freezing always apply.
 * Shape guards and fallback spend one budget. No user expression is rerun. */
export function executeCompiled<T extends object>(
  base: Snapshot<T>,
  recipe: (draft: Draft<T>) => void | undefined,
  plan: Plan,
  options?: OperationOptions,
): Snapshot<T> {
  const budget = new Budget(store.limits, options?.signal, undefined, options?.autoFreeze);
  if (!isPlan(plan)) throw new CowError('TYPE', 'Expected a prepared compiler plan');
  if (!isObject(base) || !store.has(base)) throw new CowError('OWNERSHIP', 'Expected snapshot from this engine');
  const fallback = () => Session.run(store, budget, base, (s) => runRecipe<T>(s, recipe));
  if (store.info(base, budget).collections) return fallback();
  let op: Step | undefined = plan.yes;
  if (plan.test) {
    let value: unknown = base;
    for (const key of plan.test) {
      if (!isObject(value)) return fallback();
      value = child(value, key, budget);
      if (value === mismatch) return fallback();
    }
    op = value ? plan.yes : plan.no;
  }
  if (!op) return base;
  if (op.op === 'batch') {
    const group = getGroup(op);
    if (!group) return fallback();
    const out = applyFields(base, group, budget, publish);
    return out === shapeMismatch ? fallback() : (out as Snapshot<T>);
  }
  if (op.path.length > store.limits.maxDepth + 1) return fallback();
  const result = apply(base, op, 0, budget);
  return result === mismatch ? fallback() : (result as Snapshot<T>);
}
