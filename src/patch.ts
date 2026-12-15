import { spliceMap } from './map-splice.js';
import { MapDraft } from './map-draft.js';
import { setPath, removePath } from './replay-field.js';
import { decodeCollections, encodeCollections } from './collection-wire.js';
import { replaySplice } from './replay-splice.js';
import { CowError } from './types.js';
import type { ApplyOptions, Key, Patch, Value } from './types.js';
import { type Budget, Store } from './data.js';
import { isObject, own, ownData, safeKey, isAnyDraft } from './data.js';
import type { Session } from './session.js';

/** Call only with an admitted container. Both generated and incoming operations
 * use the same frozen representation before a caller or policy can see them. */
export function rootPatch(root: object, budget: Budget, store: Store): Extract<Patch, { op: 'replaceRoot' }> {
  budget.allocation?.reserve(5); // Record, three fields and empty path.
  return Object.freeze({
    op: 'replaceRoot',
    path: Object.freeze([] as const),
    ...(store.info(root, budget).collections ? encodeCollections(root, store, budget) : { value: root }),
  } as Extract<Patch, { op: 'replaceRoot' }>);
}
function record(v: unknown): object {
  if (!isObject(v) || isAnyDraft(v) || Array.isArray(v)) throw new CowError('PATCH', 'Patch must be a plain record');
  const proto = Object.getPrototypeOf(v);
  if (proto !== null && proto !== Object.prototype) throw new CowError('PATCH', 'Invalid patch prototype');
  return v;
}
function exact(o: object, fields: readonly string[], budget: Budget): void {
  const keys = Reflect.ownKeys(o);
  budget.allocation?.reserve(1 + keys.length);
  budget.spend(keys.length);
  if (keys.length !== fields.length || keys.some((k) => typeof k !== 'string' || !fields.includes(k)))
    throw new CowError('PATCH', 'Unexpected patch fields');
}
/** Only this decoder writes the result. Store each admitted element directly
 * in its final slot so the batch retains no caller-owned patch references. */
function list<T>(v: unknown, max: number, budget: Budget, decode: (raw: unknown) => T): readonly T[] {
  if (!isObject(v) || isAnyDraft(v) || !Array.isArray(v) || Object.getPrototypeOf(v) !== Array.prototype)
    throw new CowError('PATCH', 'Expected ordinary array');
  const len = ownData(v, 'length', budget, false);
  if (typeof len !== 'number' || !Number.isSafeInteger(len) || len < 0 || len > max)
    throw new CowError('LIMIT', 'Patch array length exceeded');
  budget.allocation?.ensure(2 + len); // Minimum own-key list for a valid dense input.
  const keys = Reflect.ownKeys(v);
  budget.allocation?.reserve(1 + keys.length);
  budget.spend(keys.length);
  if (keys.length !== len + 1) throw new CowError('PATCH', 'Patch arrays must be dense');
  budget.allocation?.reserve(1 + len);
  const out: T[] = [];
  for (let i = 0; i < len; i++) {
    budget.spend();
    out.push(decode(ownData(v, String(i), budget)));
  }
  return out;
}
function count(v: unknown): number {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0 || Object.is(v, -0))
    throw new CowError('PATCH', 'Invalid nonnegative integer');
  return v;
}
function parsePath(v: unknown, budget: Budget): readonly Key[] {
  return Object.freeze(
    list(v, budget.limits.maxDepth, budget, (k) => {
      if (typeof k === 'string') {
        safeKey(k, budget.limits);
        return k;
      }
      return count(k);
    }),
  );
}
// Fixed protocol shapes are shared across calls.
const valueFields = ['op', 'path', 'value'];
const removeFields = ['op', 'path'];
const spliceFields = ['op', 'path', 'index', 'deleteCount', 'items'];
const markerGroups = [[], ['sets'], ['maps'], ['sets', 'maps']] as const;
/** Admission depends only on the operation, its data and the engine limits.
 * Paths may refer to a subtree created by an earlier operation in this batch. */
function normalize(
  raw: unknown,
  store: Store,
  budget: Budget,
  allowCollections: boolean,
  decoded: (p: Patch, value: unknown) => void,
): Patch {
  budget.spend();
  const o = record(raw);
  const op = ownData(o, 'op', budget);
  if (op !== 'replaceRoot' && op !== 'set' && op !== 'remove' && op !== 'splice' && op !== 'mapSplice') {
    throw new CowError('PATCH', 'Unknown patch operation');
  }
  if (op === 'mapSplice' && !allowCollections) throw new CowError('PATCH', 'Map patches require native replay');
  const fields = op === 'mapSplice' || op === 'splice' ? spliceFields : op === 'remove' ? removeFields : valueFields;
  const encoded = allowCollections && op !== 'remove';
  const hasMaps = encoded && own(o, 'maps');
  const markerFields = markerGroups[Number(encoded && own(o, 'sets')) + 2 * Number(hasMaps)]!;
  if (markerFields.length) budget.allocation?.reserve(1 + fields.length + markerFields.length);
  exact(o, markerFields.length ? [...fields, ...markerFields] : fields, budget);
  // A Map uses two wire slots per entry. Admit that envelope in a private
  // store, then enforce the recipient limits on the decoded logical data.
  if (hasMaps) budget.allocation?.reserve(15); // Parser store, ownership table and its extended wire limits.
  const wireStore = hasMaps ? new Store({ ...store.limits, maxArrayLength: 2 * store.limits.maxArrayLength }) : store;
  const finish = (patch: Patch): Patch => {
    if (!markerFields.length || patch.op === 'remove') return patch;
    const markers: { sets?: readonly (readonly Key[])[]; maps?: readonly (readonly Key[])[] } = {};
    for (const field of markerFields) {
      const paths = Object.freeze(list(ownData(o, field, budget), budget.limits.maxNodes, budget, (v) => parsePath(v, budget)));
      if (!paths.length) throw new CowError('PATCH', 'Empty collection marker list');
      markers[field as 'sets' | 'maps'] = paths;
    }
    budget.allocation?.reserve(9);
    const result = Object.freeze({ ...patch, ...markers });
    const isList = patch.op === 'splice' || patch.op === 'mapSplice';
    decoded(
      result,
      decodeCollections(isList ? patch.items : patch.value, markers.sets ?? [], markers.maps ?? [], wireStore, store, budget, isList),
    );
    return result;
  };
  const path = parsePath(ownData(o, 'path', budget), budget);
  switch (op) {
    case 'replaceRoot':
      if (path.length) throw new CowError('PATCH', 'Replacement requires an empty path');
      return finish(rootPatch(wireStore.importRoot(ownData(o, 'value', budget), budget), budget, wireStore));
    case 'set': {
      if (!path.length) throw new CowError('PATCH', 'Use replaceRoot to replace a root');
      const value = wireStore.import(ownData(o, 'value', budget), budget);
      budget.allocation?.reserve(4);
      return finish(Object.freeze({ op, path, value: value as Value }));
    }
    case 'remove':
      if (!path.length) throw new CowError('PATCH', 'Root removal is unsupported');
      if (typeof path[path.length - 1] !== 'string') throw new CowError('PATCH', 'Remove requires a record property');
      budget.allocation?.reserve(3);
      return Object.freeze({ op, path });
    case 'mapSplice':
    case 'splice': {
      const index = count(ownData(o, 'index', budget));
      const deleteCount = count(ownData(o, 'deleteCount', budget));
      const keys = op === 'mapSplice' ? new Set() : undefined;
      let slot = 0;
      const items = Object.freeze(
        list(ownData(o, 'items', budget), (op === 'mapSplice' ? 2 : 1) * budget.limits.maxArrayLength, budget, (item) => {
          if (keys && slot++ % 2 === 0) {
            budget.allocation?.reserve(1);
            if (keys.has(item)) throw new CowError('PATCH', 'Duplicate Map key');
            keys.add(item);
          }
          return wireStore.import(item, budget) as Value;
        }),
      );
      if (op === 'mapSplice' && items.length % 2) throw new CowError('PATCH', 'Missing Map entry value');
      budget.allocation?.reserve(6);
      return finish(Object.freeze({ op, path, index, deleteCount, items }));
    }
  }
}
export function applyBatch(session: Session, store: Store, input: unknown, budget: Budget, options?: ApplyOptions): void {
  const authorize = options?.authorize;
  if (authorize !== undefined && typeof authorize !== 'function') throw new CowError('AUTHORIZATION', 'Invalid authorization callback');
  let decoded: Map<Patch, unknown> | undefined;
  const batch = list(input, budget.limits.maxPatches, budget, (raw) =>
    normalize(raw, store, budget, session.allowCollections, (p, v) => {
      (decoded ??= new Map()).set(p, v);
    }),
  );
  // From here on only admitted operations are read. Check each target against
  // the current private draft after policy grants that operation.
  for (const p of batch) {
    if (authorize) {
      budget.check();
      const allowed = authorize(p);
      budget.check(); // A policy may synchronously cancel this batch.
      if (allowed !== true) throw new CowError('AUTHORIZATION', 'Patch denied');
    }
    switch (p.op) {
      case 'replaceRoot':
        session.replaceRoot((decoded?.get(p) ?? p.value) as object);
        break;
      case 'set':
        setPath(session, p.path, decoded?.get(p) ?? p.value);
        break;
      case 'remove':
        removePath(session, p.path);
        break;
      case 'mapSplice': {
        const map = session.locate(p.path).collection;
        if (!(map instanceof MapDraft)) throw new CowError('PATCH', 'Expected a Map');
        spliceMap(map, p.index, p.deleteCount, (decoded?.get(p) ?? p.items) as readonly unknown[]);
        break;
      }
      case 'splice':
        replaySplice(session, p.path, p.index, p.deleteCount, (decoded?.get(p) ?? p.items) as readonly unknown[]);
        break;
    }
  }
}
