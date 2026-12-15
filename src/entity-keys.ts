import { isObject, own, ownData, readOwn, safeKey } from './data.js';
import type { Budget } from './budget.js';
import type { Key, ReconcileOptions } from './types.js';
import { CowError } from './types.js';

export interface KeyRule {
  field?: string;
  nested?: Map<Key, KeyRule>;
}

/** Resolve declarations once. Numeric array positions and string record keys
 * stay distinct, including the empty path for a root array. Options are trusted
 * application configuration. Invalid or conflicting declarations fail up front. */
export function keyRules(rules: ReconcileOptions['arrayKeys'], budget: Budget): KeyRule | undefined {
  if (rules === undefined) return undefined;
  if (!Array.isArray(rules)) throw new CowError('TYPE', 'Expected an array of entity key declarations');
  if (rules.length === 0) return undefined;
  budget.allocation?.reserve(1);
  const root: KeyRule = {};
  for (const rule of rules) {
    budget.spend();
    if (!Array.isArray(rule?.path) || typeof rule.field !== 'string') throw new CowError('TYPE', 'Invalid entity key declaration');
    safeKey(rule.field, budget.limits);
    let at = root;
    for (const segment of rule.path) {
      budget.spend();
      if (typeof segment === 'string') safeKey(segment, budget.limits);
      else if (!Number.isSafeInteger(segment) || segment < 0 || Object.is(segment, -0))
        throw new CowError('KEY', 'Invalid entity key path');
      if (!at.nested) {
        budget.allocation?.reserve(1);
        at.nested = new Map();
      }
      let child = at.nested.get(segment);
      if (!child) {
        budget.allocation?.reserve(2);
        at.nested.set(segment, (child = {}));
      }
      at = child;
    }
    if (at.field !== undefined) throw new CowError('KEY', 'Duplicate entity key declaration');
    at.field = rule.field;
  }
  return root;
}

const missing = Symbol(),
  minusZero = Symbol(),
  duplicate = Symbol();
function id(row: unknown, field: string, external?: Budget): unknown {
  if (!isObject(row) || Array.isArray(row) || !own(row, field)) return missing;
  const value = external ? ownData(row, field, external) : readOwn(row, field);
  // An ID is an own scalar. Preserve signed zero and distinguish an explicitly
  // present undefined from a missing field without stringifying domain values.
  return isObject(value) ? missing : Object.is(value, -0) ? minusZero : value;
}

/** Equal positional IDs need no index, even when duplicated. At the first
 * disagreement index both entire lists so a late duplicate cannot change a
 * matching decision already made. Ambiguous rows use their original position. */
export function byEntity(old: readonly unknown[], incoming: readonly unknown[], field: string, budget: Budget, external = false) {
  let index: Map<unknown, object | typeof duplicate> | undefined;
  let repeated: Set<unknown>;
  return (position: number, row: object): unknown => {
    const prior = position < old.length ? old[position] : undefined;
    const key = id(row, field, external ? budget : undefined);
    if (key === missing || key === id(prior, field)) return prior;
    if (!index) {
      budget.allocation?.reserve(3);
      index = new Map();
      repeated = new Set();
      const seen = new Set();
      for (const item of old) {
        budget.spend();
        const value = id(item, field);
        if (value === missing) continue;
        if (index.has(value)) index.set(value, duplicate);
        else {
          budget.allocation?.reserve(1);
          index.set(value, item as object);
        }
      }
      for (const item of incoming) {
        budget.spend();
        const value = id(item, field, external ? budget : undefined);
        if (value === missing) continue;
        if (!seen.has(value)) {
          budget.allocation?.reserve(1);
          seen.add(value);
        } else if (!repeated.has(value)) {
          budget.allocation?.reserve(1);
          repeated.add(value);
        }
      }
    }
    const match = index.get(key);
    return match && match !== duplicate && !repeated.has(key) ? match : prior;
  };
}
