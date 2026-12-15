import { isObject, own, put, readOwn, indexOf, shallow, type Budget } from './data.js';
import { defaultStore as store } from './default-store.js';
import type { Instruction } from './compiled-runtime.js';
import type { Scalar } from './types.js';
import { changedFieldMeta } from './share-field.js';

export interface FieldGroup {
  value?: Scalar;
  assigned?: boolean;
  children?: Map<string, FieldGroup>;
}
export const shapeMismatch = Symbol();
/** Overlapping a parent write with a child access requires sequential dynamic
 * shape checking. Keep such recipes on the normal executor. Repeated writes to
 * the same verified scalar keep the last literal and retain its original key order. */
export function groupFields(writes: readonly Instruction[]): FieldGroup | undefined {
  const root: FieldGroup = {};
  for (const write of writes) {
    let node = root;
    for (const key of write.path) {
      if (node.assigned) return;
      const children = (node.children ??= new Map());
      let child = children.get(key);
      if (!child) {
        child = {};
        children.set(key, child);
      }
      node = child;
    }
    if (node.children) return;
    node.assigned = true;
    node.value = write.value;
  }
  return root;
}

/** All properties are read from admitted data. The equality proof is local
 * to each occurrence of a path even if two branches share one old object. */
export function applyFields(
  base: object,
  group: FieldGroup,
  budget: Budget,
  publish: (out: object, budget: Budget) => object,
): object | typeof shapeMismatch {
  const info = store.info(base, budget);
  let copy: object | undefined,
    changes = 0,
    firstBefore: unknown,
    firstAfter: unknown;
  for (const [key, plan] of group.children!) {
    budget.spend();
    if (!own(base, key) || (Array.isArray(base) && indexOf(key) === undefined)) return shapeMismatch;
    const before = readOwn(base, key);
    let after: unknown;
    if (plan.assigned) {
      if (isObject(before)) return shapeMismatch;
      after = plan.value;
    } else {
      if (!isObject(before)) return shapeMismatch;
      after = applyFields(before, plan, budget, publish);
      if (after === shapeMismatch) return shapeMismatch;
    }
    if (!Object.is(before, after)) {
      if (!copy) {
        copy = shallow(base, budget, info.arity);
        firstBefore = before;
        firstAfter = after;
      }
      put(copy, key, after, budget);
      changes++;
    }
  }
  if (!copy) return base;
  const meta = changes === 1 ? changedFieldMeta(info, firstBefore, firstAfter, store, budget) : undefined;
  return meta ? store.finish(copy, meta, budget) : publish(copy, budget);
}
