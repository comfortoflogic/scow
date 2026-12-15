import { isObject, put, readOwn, shallow } from './data.js';
import type { Budget, Store } from './data.js';
import { SequenceMatcher } from './sequence-match.js';
import { byEntity, type KeyRule } from './entity-keys.js';
import { equalsAdmitted } from './equal-input.js';
import { keyedRefresh } from './keyed-refresh.js';

/** A root entity array can match and publish a late edit in one traversal.
 * For records, preserve the cheaper ordinary equality check before attempting
 * nested entity matching. All fallback work shares the caller's budget. */
export function reconcileInput(previous: object, incoming: unknown, store: Store, budget: Budget, rules?: KeyRule): object {
  const keyedRoot = rules?.field !== undefined && Array.isArray(previous);
  if (!keyedRoot && equalsAdmitted(previous, incoming, store, budget)) return previous;
  if (rules) {
    const direct = keyedRefresh(previous, incoming, rules, store, budget);
    if (direct) return direct;
  }
  if (keyedRoot && equalsAdmitted(previous, incoming, store, budget)) return previous;
  return shareSnapshot(previous, store.importRoot(incoming, budget), store, budget, rules);
}

// Admission has already checked depth, expanded size, descriptors and cycles.
// Keep both sides of the identity relation: one incoming object always gets
// one output, and two distinct incoming objects cannot collapse to one output.
export function shareSnapshot(previous: object, incoming: object, store: Store, budget: Budget, rules?: KeyRule): object {
  if (previous === incoming) return previous;
  budget.allocation?.reserve(2);
  const resolved = new WeakMap<object, object>();
  const used = new WeakSet<object>();
  let sequences: SequenceMatcher | undefined;
  function matcher(): SequenceMatcher {
    if (!sequences) {
      budget.allocation?.reserve(1);
      sequences = new SequenceMatcher(store, budget);
    }
    return sequences;
  }
  function visit(old: unknown, next: object, rule?: KeyRule): object {
    budget.spend();
    const known = resolved.get(next);
    if (known) return known;
    const array = Array.isArray(next);
    const candidate = isObject(old) && Array.isArray(old) === array ? old : undefined;
    const meta = store.info(next, budget);
    const keys = array ? undefined : store.keys(next, budget);
    const oldKeys = candidate && !array ? store.keys(candidate, budget) : undefined;
    let matches = !!candidate && !used.has(candidate) && store.info(candidate, budget).arity === meta.arity;
    let changed = false;
    let matchRow: ReturnType<SequenceMatcher['forArray']> | undefined;
    for (let i = 0; i < meta.arity; i++) {
      budget.spend();
      const key = keys ? keys[i]! : i;
      const child = readOwn(next, key);
      const prior = candidate ? readOwn(candidate, key) : undefined;
      let value = child;
      if (isObject(child)) {
        let aligned = prior;
        if (array && Array.isArray(candidate) && prior !== child && !resolved.has(child)) {
          if (!matchRow) {
            if (rule?.field !== undefined) matchRow = byEntity(candidate, next, rule.field, budget);
            else matchRow = matcher().forArray(candidate, used);
          }
          aligned = matchRow(i, child);
        } else if (!array && !isObject(prior) && !resolved.has(child)) {
          aligned = matcher().relocated(previous, child, used);
        }
        value = visit(aligned, child, rule?.nested?.get(key));
      }
      if (!Object.is(value, child)) changed = true;
      if ((oldKeys && oldKeys[i] !== key) || !Object.is(value, prior)) matches = false;
    }
    let output: object;
    if (candidate && matches && !used.has(candidate)) output = candidate;
    else if (!changed && !used.has(next)) output = next;
    else {
      // Only a mixture of old and incoming references, or a contested identity,
      // needs a third container. The value tree (and hence its metadata) is identical.
      output = shallow(next, budget, meta.arity);
      for (let i = 0; i < meta.arity; i++) {
        const key = keys ? keys[i]! : String(i);
        const child = readOwn(next, key);
        if (isObject(child)) put(output, key, resolved.get(child)!, budget);
      }
      store.finish(output, meta, budget);
    }
    budget.allocation?.reserve(2);
    resolved.set(next, output);
    used.add(output);
    return output;
  }
  return visit(previous, incoming, rules);
}
