import { replayKeepsOrder } from './record-order.js';
import { table } from './native-map.js';
import { diffMap } from './diff-map.js';
import { sameData } from './schema.js';
import { encodeCollections } from './collection-wire.js';
import { members } from './native-set.js';
import { rootPatch } from './patch.js';
import { CowError } from './types.js';
import type { Key, Patch, Value } from './types.js';
import type { Budget, Store } from './data.js';

declare const __SCOW_V8__: boolean;
import { isObject, own, readOwn } from './data.js';
function frozenPath(budget: Budget, path: readonly Key[], key: Key): readonly Key[] {
  budget.allocation?.reserve(2 + path.length);
  return Object.freeze([...path, key]);
}
export function diff(
  base: object,
  next: object,
  store: Store,
  budget: Budget,
  shifted?: WeakMap<object, object>,
  fields?: WeakMap<object, { base: object; key: string }>,
  setAppends?: WeakMap<object, object>,
): readonly Patch[] {
  budget.allocation?.reserve(1);
  const result: Patch[] = [];
  const emit = (p: Patch) => {
    budget.spend(p.path.length + 1);
    if (result.length >= budget.limits.maxPatches) throw new CowError('LIMIT', 'Generated patch count exceeded');
    result.push(Object.freeze(p));
  };
  const set = (path: readonly Key[], value: unknown) => {
    budget.allocation?.reserve(5); // Operation, three fields and result entry.
    if (!path.length) emit(rootPatch(value as object, budget, store));
    else if (isObject(value) && store.info(value, budget).collections)
      emit({ op: 'set', path, ...encodeCollections(value, store, budget) });
    else emit({ op: 'set', path, value: value as Value });
  };
  const remove = (path: readonly Key[]) => {
    budget.allocation?.reserve(4);
    emit({ op: 'remove', path });
  };
  const splice = (path: readonly Key[], index: number, deleteCount: number, items: readonly Value[], map = false) => {
    const op = map ? 'mapSplice' : 'splice';
    if (map) budget.allocation?.reserve(7);
    if (items.some((v) => isObject(v) && store.info(v, budget).collections)) {
      const { value, ...markers } = encodeCollections(items, store, budget, true);
      emit({ op, path, index, deleteCount, items: value as readonly Value[], ...markers });
    } else emit({ op, path, index, deleteCount, items });
  };
  const compare = (a: unknown, b: unknown, path: readonly Key[]): void => {
    budget.spend();
    if (Object.is(a, b)) return;
    if (!isObject(a) || !isObject(b) || Array.isArray(a) !== Array.isArray(b)) {
      set(path, b);
      return;
    }
    if (diffMap(a, b, path, store, budget, compare, set, splice)) return;

    const aSet = members(a),
      bSet = members(b);
    if (!!aSet !== !!bSet) {
      set(path, b);
      return;
    }
    if (aSet && bSet) {
      if (setAppends?.get(b) === a) {
        splice(path, aSet.size, 0, Object.freeze([bSet.lastMember]) as readonly Value[]);
        return;
      }
      if (setAppends?.get(a) === b) {
        splice(path, bSet.size, 1, Object.freeze([]));
        return;
      }
      budget.spend(aSet.size + bSet.size);
      budget.allocation?.reserve(2 + aSet.size + bSet.size);
      const old = [...aSet.values(budget)],
        next = [...bSet.values(budget)];
      let start = 0,
        end = 0;
      const length = Math.min(old.length, next.length);
      while (start < length && Object.is(old[start], next[start])) start++;
      while (end < length - start && Object.is(old[old.length - end - 1], next[next.length - end - 1])) end++;
      if (start === old.length && start === next.length) return;
      if (old.length === next.length) {
        const before = old[start],
          after = next[start];
        if (
          length - start - end === 1 &&
          isObject(before) &&
          isObject(after) &&
          Array.isArray(before) === Array.isArray(after) &&
          !!members(before) === !!members(after) &&
          !!table(before) === !!table(after)
        ) {
          compare(before, after, frozenPath(budget, path, start));
          return;
        }
        // Independent inputs can have identical ordered data. Only prune the
        // whole unmatched range; retaining individual equal-looking objects
        // while inserting a moved identity could duplicate a Set member.
        let i = start;
        while (i < length - end && sameData(old[i], next[i], store, budget)) i++;
        if (i === length - end) return;
      }
      budget.allocation?.reserve(8 + next.length - end - start);
      const added =
        typeof __SCOW_V8__ !== 'undefined' && __SCOW_V8__
          ? [...next].slice(start, next.length - end)
          : next.slice(start, next.length - end);
      splice(path, start, old.length - start - end, Object.freeze(added) as readonly Value[]);
      return;
    }
    if (fields) {
      // The proof belongs to these exact two endpoints. It is valid in both
      // directions, including at a moved draft reached by a different path.
      const forward = fields.get(b);
      const backward = forward?.base === a ? undefined : fields.get(a);
      const key = forward?.base === a ? forward.key : backward?.base === b ? backward.key : undefined;
      if (key !== undefined) {
        compare(readOwn(a, key), readOwn(b, key), frozenPath(budget, path, Array.isArray(a) ? Number(key) : key));
        return;
      }
    }
    if (Array.isArray(a)) {
      const avs = a as readonly unknown[],
        bvs = b as readonly unknown[];
      const al = avs.length,
        bl = bvs.length;
      if (al === bl) {
        for (let i = 0; i < al; i++) {
          budget.spend();
          const av = avs[i],
            bv = bvs[i];
          if (!Object.is(av, bv)) compare(av, bv, frozenPath(budget, path, i));
        }
        return;
      }
      let prefix = 0,
        suffix = 0;
      const common = Math.min(al, bl);
      if (shifted?.get(al < bl ? a : b) === (al < bl ? b : a)) suffix = common;
      while (prefix < common - suffix) {
        budget.spend();
        if (!Object.is(avs[prefix], bvs[prefix])) break;
        prefix++;
      }
      while (suffix < common - prefix) {
        budget.spend();
        if (!Object.is(avs[al - 1 - suffix], bvs[bl - 1 - suffix])) break;
        suffix++;
      }
      budget.allocation?.reserve(1 + bl - suffix - prefix + 7); // Items plus splice and result entry.
      const items: Value[] = [];
      for (let i = prefix; i < bl - suffix; i++) {
        budget.spend();
        items.push(bvs[i] as Value);
      }
      splice(path, prefix, al - prefix - suffix, Object.freeze(items));
      return;
    }
    const ak = store.keys(a, budget),
      bk = store.keys(b, budget);
    budget.spend(ak.length + bk.length);
    // Most field edits preserve every key and its position. Both enumerations
    // prove the fields are own data, so only their values need comparing.
    if (ak.length === bk.length && ak.every((key, i) => key === bk[i])) {
      const old = a as Record<string, unknown>,
        next = b as Record<string, unknown>;
      for (const key of ak) {
        const av = old[key],
          bv = next[key];
        if (!Object.is(av, bv)) compare(av, bv, frozenPath(budget, path, key));
      }
      return;
    }
    // Preserve insertion order of non-index record keys, even after delete/reinsert.
    if (!replayKeepsOrder(a, b, ak, bk)) {
      for (const k of ak) remove(frozenPath(budget, path, k));
      for (const k of bk) set(frozenPath(budget, path, k), readOwn(b, k));
      return;
    }
    for (const k of ak) {
      if (!own(b, k)) remove(frozenPath(budget, path, k));
      else {
        const av = readOwn(a, k),
          bv = readOwn(b, k);
        if (!Object.is(av, bv)) compare(av, bv, frozenPath(budget, path, k));
      }
    }
    for (const k of bk) if (!own(a, k)) set(frozenPath(budget, path, k), readOwn(b, k));
  };
  budget.allocation?.reserve(1);
  compare(base, next, Object.freeze([]));
  return Object.freeze(result);
}
