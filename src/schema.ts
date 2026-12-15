import { table } from './native-map.js';
import { members } from './native-set.js';
import { isObject, readOwn } from './data.js';
import type { Budget, Store } from './data.js';
import { CowError } from './types.js';
import type { StandardSchemaV1 } from './types.js';

// Both inputs have passed admission. Dense arrays and records contain only
// enumerable data fields. Replay preserves record key order and signed zero.
export function sameData(left: unknown, right: unknown, store: Store, budget: Budget, equal?: WeakMap<object, object>): boolean {
  budget.spend();
  if (Object.is(left, right)) return true;
  if (!isObject(left) || !isObject(right) || Array.isArray(left) !== Array.isArray(right)) return false;
  if (equal?.get(left) === right) return true;
  const leftMap = table(left),
    rightMap = table(right);
  if (leftMap || rightMap) {
    if (!leftMap || !rightMap || leftMap.size !== rightMap.size) return false;
    const entries = rightMap.entries(budget);
    for (const [k, v] of leftMap.entries(budget)) {
      const other = entries.next().value!;
      if (!sameData(k, other[0], store, budget, equal) || !sameData(v, other[1], store, budget, equal)) return false;
    }
    return true;
  }
  const a = members(left),
    b = members(right);
  if (a || b) {
    if (!a || !b || a.size !== b.size) return false;
    const other = b.values(budget);
    for (const v of a.values(budget)) if (!sameData(v, other.next().value, store, budget, equal)) return false;
    return true;
  }
  const keys = store.keys(left, budget),
    other = store.keys(right, budget);
  budget.spend(keys.length + other.length);
  const matches =
    keys.length === other.length &&
    keys.every((key, index) => key === other[index] && sameData(readOwn(left, key), readOwn(right, key), store, budget, equal));
  // Both objects are frozen. Remember one verified partner per left object.
  // Alias ownership is checked separately when the reconciler chooses the output.
  if (matches && equal) {
    if (!equal.has(left)) budget.allocation?.reserve(1);
    equal.set(left, right);
  }
  return matches;
}

/** Call once after replay and finalization. A validator sees frozen engine
 * data and can retain it like any trusted callback. Its output never becomes
 * the published snapshot. Only the application can publish a returned result. */
export function validateSnapshot(schema: StandardSchemaV1, state: object, store: Store, budget: Budget): void {
  const standard = schema?.['~standard'];
  if (standard?.version !== 1 || typeof standard.vendor !== 'string' || typeof standard.validate !== 'function') {
    throw new CowError('SCHEMA', 'Expected a Standard Schema v1 validator');
  }
  budget.check();
  const result = standard.validate(state);
  if (!isObject(result)) throw new CowError('SCHEMA', 'Invalid Standard Schema result');
  if ('then' in result && typeof result.then === 'function') {
    // Reject this call immediately. Observe any later rejection so a rejected
    // validator promise cannot surface as an unrelated unhandled rejection.
    void Promise.resolve(result).catch(() => {});
    throw new CowError('SCHEMA', 'Snapshot validation requires a synchronous schema');
  }
  budget.check(); // The validator may have cancelled while returning a normal result.
  if ('issues' in result && result.issues !== undefined) {
    if (!Array.isArray(result.issues)) throw new CowError('SCHEMA', 'Invalid Standard Schema issues');
    throw new CowError('SCHEMA', 'Snapshot failed schema validation', result.issues);
  }
  if (!('value' in result)) throw new CowError('SCHEMA', 'Missing Standard Schema result value');
  const output = result.value;
  if (output === state) return;
  // Reuse ordinary admission for external copies, including descriptor,
  // prototype, cycle and size checks. Both passes spend the same batch budget.
  if (!sameData(state, store.import(output, budget, store.limits.maxDepth, !!store.info(state, budget).collections), store, budget)) {
    throw new CowError('SCHEMA', 'Schema changed the snapshot');
  }
}
