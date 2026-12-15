import { table } from './native-map.js';
import { isObject, own, put, readOwn, shallow, type Budget, type Store } from './data.js';
import { members } from './native-set.js';
import { CowError, type Key, type Path, type Value } from './types.js';

/** Encode only branches containing Maps or Sets. The separate list of positions means no
 * application property names or record contents can collide with a collection marker. */
export function encodeCollections(
  value: unknown,
  store: Store,
  budget: Budget,
  itemList = false,
): { value: Value; sets?: readonly Path[]; maps?: readonly Path[] } {
  const paths: Path[] = [],
    maps: Path[] = [];
  function visit(v: unknown, path: Key[], list: boolean): unknown {
    if (!isObject(v) || (!list && !store.info(v, budget).collections)) return v;
    const set = members(v),
      map = table(v);
    if (map) {
      budget.allocation?.reserve(2 + path.length + 2 * map.size);
      maps.push(Object.freeze([...path]));
    }
    if (set) {
      budget.allocation?.reserve(2 + path.length + set.size);
      paths.push(Object.freeze([...path]));
    }
    const array = map || set || Array.isArray(v);
    const out = array ? [] : Object.create(null);
    const append = (key: Key, child: unknown) => {
      budget.spend();
      path.push(key);
      put(out, String(key), visit(child, path, false), budget);
      path.pop();
    };
    if (map) {
      let i = 0;
      for (const [k, value] of map.entries(budget)) {
        append(i++, k);
        append(i++, value);
      }
    } else if (array) {
      let i = 0;
      for (const child of set?.values(budget) ?? (v as unknown[])) append(i++, child);
    } else for (const key of store.keys(v, budget)) append(key, readOwn(v, key));
    return Object.freeze(out);
  }
  const wire = visit(value, [], itemList) as Value;
  return { value: wire, ...(paths.length ? { sets: Object.freeze(paths) } : {}), ...(maps.length ? { maps: Object.freeze(maps) } : {}) };
}

interface Branch {
  kind?: 'map' | 'set';
  children: Map<Key, Branch>;
}
/** The caller already admitted the plain payload and all paths. Rebuild only
 * marked ancestors, checking container kind and uniqueness before authorization. */
export function decodeCollections(
  value: unknown,
  sets: readonly Path[],
  maps: readonly Path[],
  wireStore: Store,
  store: Store,
  budget: Budget,
  list: boolean,
): unknown {
  const root: Branch = { children: new Map() };
  for (const [kind, paths] of [
    ['map', maps],
    ['set', sets],
  ] as const)
    for (const path of paths) {
      let n = root;
      for (const key of path) {
        budget.spend();
        let next = n.children.get(key);
        if (!next) {
          budget.allocation?.reserve(4);
          next = { children: new Map() };
          n.children.set(key, next);
        }
        n = next;
      }
      if (n.kind || (list && !path.length)) throw new CowError('PATCH', 'Invalid collection marker');
      n.kind = kind;
    }
  const visit = (v: unknown, n: Branch, outerList: boolean): unknown => {
    budget.spend();
    if (!isObject(v) || (n.kind && !Array.isArray(v))) throw new CowError('PATCH', 'Collection marker requires an array');
    const arity = outerList ? (v as unknown[]).length : wireStore.info(v, budget).arity;
    const out = shallow(v, budget, arity);
    for (const [k, child] of n.children) {
      if (Array.isArray(v) !== (typeof k === 'number') || !own(v, k)) throw new CowError('PATCH', 'Invalid collection marker path');
      put(out, String(k), visit(readOwn(v, k), child, false), budget);
    }
    if (!n.kind) return out;
    if (n.kind === 'map') {
      if (arity % 2) throw new CowError('PATCH', 'Map encoding requires alternating keys and values');
      budget.spend(arity);
      budget.allocation?.reserve(1 + arity);
      const a = out as unknown[],
        map = new Map();
      for (let i = 0; i < arity; i += 2) map.set(a[i], a[i + 1]);
      if (map.size !== arity / 2) throw new CowError('PATCH', 'Duplicate encoded Map key');
      return map;
    }
    budget.spend(arity);
    budget.allocation?.reserve(1 + arity);
    const set = new Set(out as unknown[]);
    if (set.size !== arity) throw new CowError('PATCH', 'Duplicate encoded Set member');
    return set;
  };
  const decoded = visit(value, root, list);
  if (!list) return store.import(decoded, budget, store.limits.maxDepth, true);
  return (decoded as unknown[]).map((v) => store.import(v, budget, store.limits.maxDepth, true));
}
