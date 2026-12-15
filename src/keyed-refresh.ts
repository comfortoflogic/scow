import {
  addMeta,
  isAnyDraft,
  assertArrayLength,
  emptyMeta,
  isObject,
  ownData,
  put,
  readOwn,
  scalarMeta,
  shallow,
  type Budget,
  type Store,
} from './data.js';
import { byEntity, type KeyRule } from './entity-keys.js';
import { CowError } from './types.js';

const unsupported = Symbol(),
  active = Symbol();
type Match = object | typeof unsupported;

/** Admit compatible records and their declared entity arrays directly against
 * the old graph. A mismatch hands the entire call back to the general matcher.
 * Neither partial matches nor a separate per-array alias map escape this call. */
export function keyedRefresh(previous: object, incoming: unknown, rules: KeyRule, store: Store, budget: Budget): object | undefined {
  if (previous === incoming) return previous;
  if (!isObject(incoming)) return;
  budget.allocation?.reserve(2);
  const outputs = new WeakMap<object, object | typeof active>();
  const claimed = new WeakSet<object>();
  let matchedArray = false;

  function match(old: unknown, raw: object, rule?: KeyRule): Match {
    budget.spend();
    if (isAnyDraft(raw)) throw new CowError('DRAFT', 'Draft cannot cross snapshot admission');
    const known = outputs.get(raw);
    if (known === active) throw new CowError('CYCLE', 'Cyclic input graph');
    if (known) return known;
    // The general matcher can publish an already-owned incoming branch by
    // identity when no children need substitution. Preserve that choice.
    if (raw !== old && store.has(raw)) return unsupported;
    if (!isObject(old)) return unsupported;
    const array = Array.isArray(raw);
    if (array !== Array.isArray(old)) return unsupported;
    const proto = Object.getPrototypeOf(raw);
    if (array ? proto !== Array.prototype || rule?.field === undefined : proto !== null && proto !== Object.prototype) return unsupported;

    budget.allocation?.reserve(1);
    outputs.set(raw, active);
    const result = Array.isArray(old) ? entityArray(old, raw, rule!) : record(old, raw, rule);
    if (result !== unsupported) {
      budget.allocation?.reserve(1);
      outputs.set(raw, result);
      claimed.add(result);
    }
    return result;
  }

  function record(old: object, raw: object, rule?: KeyRule): Match {
    const oldKeys = store.keys(old, budget),
      keys = Reflect.ownKeys(raw);
    budget.allocation?.reserve(1 + keys.length);
    budget.spend(oldKeys.length + keys.length);
    if (oldKeys.length !== keys.length) return unsupported;
    let out: object | undefined;
    for (let i = 0; i < keys.length; i++) {
      const key = oldKeys[i]!;
      if (key !== keys[i]) return unsupported;
      const before = readOwn(old, key),
        observed = ownData(raw, key, budget);
      let value = observed;
      if (isObject(observed)) {
        value = match(before, observed, rule?.nested?.get(key));
        if (value === unsupported) return unsupported;
      } else if (!Object.is(before, observed)) scalarMeta(observed, budget);
      if (!Object.is(before, value)) {
        out ??= shallow(old, budget, oldKeys.length);
        put(out, key, value, budget);
      }
    }
    // A distinct input can require a distinct result even if all its fields
    // equal the previous fields, including across sibling keyed arrays.
    if (!out && claimed.has(old)) out = shallow(old, budget, oldKeys.length);
    if (!out) return old;
    const meta = emptyMeta(budget);
    meta.arity = oldKeys.length;
    budget.spend(oldKeys.length);
    for (const key of oldKeys) addMeta(meta, store.info(readOwn(out, key), budget), key.length, store.limits);
    return store.finish(out, meta, budget);
  }

  function entityArray(old: readonly unknown[], raw: object, rule: KeyRule): Match {
    const length = ownData(raw, 'length', budget, false) as number;
    assertArrayLength(length, store.limits);
    budget.allocation?.ensure(2 + length);
    const rows: unknown[] = Reflect.ownKeys(raw);
    budget.allocation?.reserve(1 + rows.length);
    budget.spend(rows.length);
    if (rows.length !== length + 1) throw new CowError('TYPE', 'Expected a dense entity array');
    rows.length = length;
    for (let i = 0; i < length; i++) {
      const row = ownData(raw, String(i), budget);
      if (!isObject(row)) return unsupported;
      if (isAnyDraft(row)) throw new CowError('DRAFT', 'Draft cannot cross snapshot admission');
      rows[i] = row;
    }
    const candidate = byEntity(old, rows, rule.field!, budget, true);
    matchedArray = true;
    let same = old.length === length && !claimed.has(old);
    const meta = emptyMeta(budget);
    meta.arity = length;
    for (let i = 0; i < length; i++) {
      const row = rows[i] as object;
      const value = match(candidate(i, row), row, rule.nested?.get(i));
      if (value === unsupported) return unsupported;
      // When a later mismatch triggers duplicate detection, this verified row
      // still has exactly the incoming ID. Remaining slots hold the raw rows.
      // The private dense buffer can therefore become the published array.
      rows[i] = value;
      addMeta(meta, store.info(value, budget), 0, store.limits);
      if (same && old[i] !== value) same = false;
    }
    if (same && !claimed.has(old)) return old;
    return store.finish(rows, meta, budget);
  }

  const result = match(previous, incoming, rules);
  return result === unsupported || !matchedArray ? undefined : result;
}
