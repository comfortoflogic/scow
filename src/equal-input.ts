import { isAnyDraft, arrayLength, assertArrayLength, isObject, ownData, readOwn } from './data.js';
import type { Budget, Store } from './data.js';
import { CowError } from './types.js';

/** Equality to a fully admitted graph proves every value and size constraint
 * only when descriptors, complete container shape and alias topology also
 * agree. A mismatch goes through normal admission before any result is returned. */
export function equalsAdmitted(base: object, input: unknown, store: Store, budget: Budget): boolean {
  if (base === input) return true;
  budget.allocation?.reserve(2);
  const oldForInput = new WeakMap<object, object>();
  const claimed = new WeakSet<object>();
  function match(old: unknown, raw: unknown): boolean {
    budget.spend();
    if (!isObject(raw) || !isObject(old)) return Object.is(raw, old);
    if (isAnyDraft(raw)) throw new CowError('DRAFT', 'Draft cannot cross snapshot admission');
    const known = oldForInput.get(raw);
    if (known) return known === old;
    if (claimed.has(old)) return false;
    const array = Array.isArray(old);
    if (Array.isArray(raw) !== array) return false;
    const proto = Object.getPrototypeOf(raw);
    if (array ? proto !== Array.prototype : proto !== null && proto !== Object.prototype) return false;
    budget.allocation?.reserve(2);
    oldForInput.set(raw, old);
    claimed.add(old);
    const arity = store.info(old, budget).arity;
    if (array) {
      const length = ownData(raw, 'length', budget, false) as number;
      assertArrayLength(length, store.limits);
      if (length !== arrayLength(old)) return false;
      budget.allocation?.ensure(2 + length);
    }
    const keys = Reflect.ownKeys(raw);
    budget.allocation?.reserve(1 + keys.length);
    budget.spend(keys.length);
    if (keys.length !== arity + Number(array)) return false;
    const oldKeys = array ? undefined : store.keys(old, budget);
    // Inspect even a nested shared reference so an external sibling cannot
    // impersonate another occurrence of a descendant hidden under that edge.
    for (let i = 0; i < arity; i++) {
      const key = oldKeys ? oldKeys[i]! : String(i);
      if (oldKeys && key !== keys[i]) return false;
      if (!match(readOwn(old, key), ownData(raw, key, budget))) return false;
    }
    return true;
  }
  return match(base, input);
}
