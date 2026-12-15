import { importMap } from './native-map.js';
import { importSet } from './native-set.js';
import { CowError } from './types.js';
import type { Limits, Scalar } from './types.js';
import { Budget } from './budget.js';
import { emptyRecord } from './shallow.js';
export { Budget, getLimits } from './budget.js';
export { shallow } from './shallow.js';
import { addMeta, addScalarField, emptyMeta, importScalar, scalarMeta, type Meta } from './data-meta.js';
export { addMeta, emptyMeta, importScalar, scalarMeta, type Meta } from './data-meta.js';

export type Container = object;
export type Data = Scalar | Container;
declare const __SCOW_V8__: boolean;
const isV8 = typeof __SCOW_V8__ !== 'undefined' && __SCOW_V8__;
// Empty admitted records and arrays have identical size counts. Only these
// private counts are shared. Each input still gets its own frozen container.
const emptySize: Meta = Object.freeze({ nodes: 1, depth: 1, units: 0, arity: 0 });
import { isLiveDraft } from './draft-lookup.js';
export { isAnyDraft } from './draft-lookup.js';
export const own = (o: object, k: PropertyKey): boolean => Object.hasOwn(o, k);
export const isObject = (v: unknown): v is object => typeof v === 'object' && v !== null;
// INTERNAL ONLY: Store nodes and private shallow copies contain own data properties exclusively.
// Untrusted inputs must use ownData(), which examines descriptors without invoking getters.
export const readOwn = (o: object, k: PropertyKey): unknown => (own(o, k) ? (o as Record<PropertyKey, unknown>)[k] : undefined);
export function put(o: object, k: string, value: unknown, budget: Budget): void {
  // Define an own data property; never dispatch to an inherited setter.
  if (Object.getPrototypeOf(o) === null || own(o, k)) (o as Record<string, unknown>)[k] = value;
  else {
    budget.allocation?.reserve(5); // Descriptor and its four fields.
    Object.defineProperty(o, k, { value, writable: true, enumerable: true, configurable: true });
  }
}
export function safeKey(k: string, limits: Readonly<Limits>): void {
  const len = k.length;
  if (len === 9 ? k === '__proto__' || k === 'prototype' : len === 11 && k === 'constructor') {
    throw new CowError('KEY', `Reserved key: ${k}`);
  }
  if (len > limits.maxStringLength) throw new CowError('LIMIT', 'Property key too long');
}
export function indexOf(k: string): number | undefined {
  if (k.length === 0 || k.length > 10) return undefined;
  const n = Number(k);
  return Number.isInteger(n) && n >= 0 && n < 0xffff_ffff && String(n) === k ? n : undefined;
}
export function ownData(o: object, key: PropertyKey, budget: Budget, enumerable = true): unknown {
  // Both data and accessor descriptors have four fields when present.
  budget.allocation?.reserve(5);
  const d = Object.getOwnPropertyDescriptor(o, key);
  if (!d || typeof d.writable !== 'boolean' || d.enumerable !== enumerable)
    throw new CowError('TYPE', 'Expected own enumerable data property');
  return d.value;
}
export function assertArrayLength(n: number, limits: Readonly<Limits>): void {
  if (!Number.isSafeInteger(n) || n < 0 || n > limits.maxArrayLength) throw new CowError('LIMIT', 'Array length out of bounds');
}
export function arrayLength(o: object): number {
  // All callers supply an admitted array or its private mutable copy.
  return (o as unknown[]).length;
}
export function setLength(o: object, n: number): void {
  Object.defineProperty(o, 'length', { value: n });
}

/** A Store owns only canonical, deeply immutable nodes. Metadata never leaves this module. */
export class Store {
  readonly #meta = new WeakMap<object, Meta>();
  constructor(readonly limits: Readonly<Limits>) {}
  has(v: object): boolean {
    return this.#meta.has(v);
  }
  getMeta(v: object): Meta | undefined {
    return this.#meta.get(v);
  }
  /** Published nodes have exact enumerable key counts before enumeration. */
  keys(v: object, budget: Budget): string[] {
    budget.allocation?.reserve(1 + this.info(v, budget).arity);
    return Object.keys(v);
  }
  info(v: unknown, budget: Budget): Meta {
    if (!isObject(v)) return scalarMeta(v, budget);
    const m = this.#meta.get(v);
    if (!m) throw new CowError('OWNERSHIP', 'Unowned object in state');
    return m;
  }
  finish(o: object, meta: Meta, budget: Budget): object {
    budget.allocation?.reserve(1); // Ownership table entry.
    // Freeze only when autoFreeze is enabled on the engine or operation options.
    if (budget.autoFreeze) Object.freeze(o);
    this.#meta.set(o, meta);
    return o;
  }
  /** Root admission is shared by snapshots, explicit replacement and patch replay. */
  importRoot(value: unknown, budget: Budget, allowCollections = false, aliases?: Map<object, object | null>): object {
    try {
      const out = this.import(value, budget, this.limits.maxDepth, allowCollections, aliases);
      if (!isObject(out)) throw new CowError('TYPE', 'Snapshot root must be a record or array');
      return out;
    } finally {
      // Reflection can cancel on the last property or while raising its own error.
      budget.check();
    }
  }
  /** Copy ordinary external data without invoking accessors. Hostile Proxy traps cannot be excluded portably. */
  import(
    value: unknown,
    budget: Budget,
    maxDepth = this.limits.maxDepth,
    allowCollections = false,
    aliases?: Map<object, object | null>,
  ): Data {
    const limits = this.limits;
    // Scalar assignments and references to this store's frozen nodes have no
    // external graph to traverse. Charge the same visit and depth limit.
    if (!isObject(value)) return importScalar(value, budget);
    const rootMeta = this.#meta.get(value);
    if (rootMeta) {
      if (rootMeta.collections && !allowCollections) throw new CowError('TYPE', 'Collection input requires create');
      budget.spend();
      if (rootMeta.depth > maxDepth) throw new CowError('LIMIT', 'Snapshot nesting too deep');
      return value;
    }
    // Fast path for uncounted, unaliased plain records whose fields are scalars,
    // owned snapshots, or at most one unowned flat leaf record (avoids WeakSet,
    // WeakMap, and recursive closure setup on small payloads like RTK Query or add).
    if (!aliases && !budget.allocation) {
      if (isLiveDraft(value)) throw new CowError('DRAFT', 'Draft cannot cross snapshot admission');
      let rootArray: boolean;
      try {
        rootArray = Array.isArray(value);
      } catch {
        throw new CowError('DRAFT', 'Draft cannot cross snapshot admission');
      }
      if (!rootArray) {
        const proto = Object.getPrototypeOf(value);
        if (proto === Object.prototype || proto === null) {
          budget.spend();
          if (1 > maxDepth) throw new CowError('LIMIT', 'Snapshot nesting too deep');
          const names = Object.getOwnPropertyNames(value);
          const syms = Object.getOwnPropertySymbols(value);
          budget.spend(names.length + syms.length);
          if (names.length + syms.length > limits.maxObjectKeys) throw new CowError('LIMIT', 'Too many object keys');
          if (syms.length) throw new CowError('KEY', 'Symbol keys are unsupported');
          if (names.length === 0) return this.finish(emptyRecord(), emptySize, budget);
          const out = emptyRecord();
          const meta: Meta = { nodes: 1, depth: 1, units: 0, arity: names.length };
          let firstRaw: object | undefined;
          let firstOut: object | undefined;
          let firstMeta: Meta | undefined;
          let i = 0;
          for (; i < names.length; i++) {
            const k = names[i]!;
            safeKey(k, limits);
            const raw = ownData(value, k, budget);
            if (!isObject(raw)) {
              out[k] = addScalarField(raw, meta, k.length, budget);
              continue;
            }
            const childOwned = this.#meta.get(raw);
            if (childOwned) {
              budget.spend();
              if (2 > maxDepth) throw new CowError('LIMIT', 'Snapshot nesting too deep');
              if (!allowCollections && childOwned.collections) throw new CowError('TYPE', 'Collection input requires create');
              if (1 + childOwned.depth > maxDepth) throw new CowError('LIMIT', 'Snapshot nesting too deep');
              addMeta(meta, childOwned, k.length, limits);
              out[k] = raw;
              continue;
            }
            if (raw === value) throw new CowError('CYCLE', 'Cyclic input graph');
            if (raw === firstRaw) {
              budget.spend();
              if (2 > maxDepth || 1 + firstMeta!.depth > maxDepth) throw new CowError('LIMIT', 'Snapshot nesting too deep');
              addMeta(meta, firstMeta!, k.length, limits);
              out[k] = firstOut!;
              continue;
            }
            if (firstRaw !== undefined) {
              // Second distinct unowned child: hand off remaining keys to full graph import
              // without re-reading any already-inspected descriptors.
              return this.#importRecordTail(value, out, meta, names, i, k, raw, firstRaw, firstOut!, budget, maxDepth, allowCollections);
            }
            // Try importing this sole unowned child as a flat scalar/owned leaf record.
            if (isLiveDraft(raw)) throw new CowError('DRAFT', 'Draft cannot cross snapshot admission');
            let leafArray: boolean;
            try {
              leafArray = Array.isArray(raw);
            } catch {
              throw new CowError('DRAFT', 'Draft cannot cross snapshot admission');
            }
            if (leafArray) {
              return this.#importRecordTail(value, out, meta, names, i, k, raw, undefined, undefined, budget, maxDepth, allowCollections);
            }
            const leafProto = Object.getPrototypeOf(raw);
            if (leafProto !== Object.prototype && leafProto !== null) {
              return this.#importRecordTail(value, out, meta, names, i, k, raw, undefined, undefined, budget, maxDepth, allowCollections);
            }
            budget.spend();
            if (2 > maxDepth) throw new CowError('LIMIT', 'Snapshot nesting too deep');
            const leafNames = Object.getOwnPropertyNames(raw);
            const leafSyms = Object.getOwnPropertySymbols(raw);
            budget.spend(leafNames.length + leafSyms.length);
            if (leafNames.length + leafSyms.length > limits.maxObjectKeys) throw new CowError('LIMIT', 'Too many object keys');
            if (leafSyms.length) throw new CowError('KEY', 'Symbol keys are unsupported');
            if (leafNames.length === 0) {
              firstRaw = raw;
              firstOut = this.finish(emptyRecord(), emptySize, budget);
              firstMeta = emptySize;
              addMeta(meta, emptySize, k.length, limits);
              out[k] = firstOut;
              continue;
            }
            const leafOut = emptyRecord();
            const leafMeta: Meta = { nodes: 1, depth: 1, units: 0, arity: leafNames.length };
            let j = 0;
            let leafSimple = true;
            for (; j < leafNames.length; j++) {
              const lk = leafNames[j]!;
              safeKey(lk, limits);
              const lraw = ownData(raw, lk, budget);
              if (!isObject(lraw)) {
                leafOut[lk] = addScalarField(lraw, leafMeta, lk.length, budget);
                continue;
              }
              const lOwned = this.#meta.get(lraw);
              if (lOwned) {
                budget.spend();
                if (3 > maxDepth) throw new CowError('LIMIT', 'Snapshot nesting too deep');
                if (!allowCollections && lOwned.collections) throw new CowError('TYPE', 'Collection input requires create');
                if (2 + lOwned.depth > maxDepth) throw new CowError('LIMIT', 'Snapshot nesting too deep');
                addMeta(leafMeta, lOwned, lk.length, limits);
                leafOut[lk] = lraw;
                continue;
              }
              if (lraw === raw || lraw === value) throw new CowError('CYCLE', 'Cyclic input graph');
              // Deeper unowned object inside child: continue seamlessly with shared seen map
              // (null values mark active ancestors for cycle detection).
              leafSimple = false;
              const seen = new Map<object, object | null>([[value, null]]);
              const finishedLeaf = this.#importRecordTail(
                raw,
                leafOut,
                leafMeta,
                leafNames,
                j,
                lk,
                lraw,
                undefined,
                undefined,
                budget,
                maxDepth,
                allowCollections,
                2,
                seen,
              );
              addMeta(meta, this.#meta.get(finishedLeaf)!, k.length, limits);
              out[k] = finishedLeaf;
              return this.#importRemainingKeys(value, out, meta, names, i + 1, seen, budget, maxDepth, allowCollections, 1);
            }
            if (leafSimple) {
              firstRaw = raw;
              firstOut = this.finish(leafOut, leafMeta, budget);
              firstMeta = leafMeta;
              addMeta(meta, leafMeta, k.length, limits);
              out[k] = firstOut;
            }
          }
          return this.finish(out, meta, budget);
        }
      }
    }
    return this.#importGraph(value, budget, maxDepth, allowCollections, aliases);
  }
  #importRecordTail(
    parent: object,
    out: Record<string, unknown>,
    meta: Meta,
    names: string[],
    index: number,
    key: string,
    firstPending: object,
    firstRaw: object | undefined,
    firstOut: object | undefined,
    budget: Budget,
    maxDepth: number,
    allowCollections: boolean,
    depth = 1,
    seen = new Map<object, object | null>(),
  ): object {
    if (firstRaw !== undefined) seen.set(firstRaw, firstOut!);
    seen.set(parent, null);
    const val = this.#importGraph(firstPending, budget, maxDepth, allowCollections, seen, depth + 1);
    addMeta(meta, this.#meta.get(val as object)!, key.length, this.limits);
    out[key] = val;
    return this.#importRemainingKeys(parent, out, meta, names, index + 1, seen, budget, maxDepth, allowCollections, depth);
  }
  #importRemainingKeys(
    parent: object,
    out: Record<string, unknown>,
    meta: Meta,
    names: string[],
    start: number,
    seen: Map<object, object | null>,
    budget: Budget,
    maxDepth: number,
    allowCollections: boolean,
    depth: number,
  ): object {
    const limits = this.limits;
    for (let i = start; i < names.length; i++) {
      const k = names[i]!;
      safeKey(k, limits);
      const raw = ownData(parent, k, budget);
      if (!isObject(raw)) {
        out[k] = addScalarField(raw, meta, k.length, budget);
      } else {
        const val = this.#importGraph(raw, budget, maxDepth, allowCollections, seen, depth + 1);
        addMeta(meta, this.#meta.get(val as object)!, k.length, limits);
        out[k] = val;
      }
    }
    this.finish(out, meta, budget);
    seen.set(parent, out);
    return out;
  }
  #importGraph(
    value: unknown,
    budget: Budget,
    maxDepth: number,
    allowCollections: boolean,
    aliases?: Map<object, object | null>,
    startDepth = 1,
  ): Data {
    const limits = this.limits;
    budget.allocation?.reserve(2);
    // Call-local Map avoids WeakMap/WeakSet ephemeron overhead during admission.
    // A null entry marks an in-progress ancestor for cycle detection until replaced by its finished node.
    const seen = aliases ?? new Map<object, object | null>();
    let lastMeta: Meta = emptySize;
    const visit = (v: unknown, depth: number): Data => {
      budget.spend();
      if (!isObject(v)) {
        scalarMeta(v, budget);
        return v as Scalar;
      }
      // Engine-owned nodes are never drafts and never cycles; check #meta
      // first to avoid draft scans, Array.isArray, and repeated Map lookups.
      const ownedMeta = this.#meta.get(v);
      if (ownedMeta) {
        if (depth > maxDepth) throw new CowError('LIMIT', 'Snapshot nesting too deep');
        if (!allowCollections && ownedMeta.collections) throw new CowError('TYPE', 'Collection input requires create');
        if (depth - 1 + ownedMeta.depth > maxDepth) throw new CowError('LIMIT', 'Snapshot nesting too deep');
        lastMeta = ownedMeta;
        return v;
      }
      if (isLiveDraft(v)) throw new CowError('DRAFT', 'Draft cannot cross snapshot admission');
      let array: boolean;
      try {
        array = Array.isArray(v);
      } catch {
        throw new CowError('DRAFT', 'Draft cannot cross snapshot admission');
      }
      if (depth > maxDepth) throw new CowError('LIMIT', 'Snapshot nesting too deep');
      const existing = seen.get(v);
      if (existing !== undefined) {
        if (existing === null) throw new CowError('CYCLE', 'Cyclic input graph');
        const em = this.#meta.get(existing)!;
        if (!allowCollections && em.collections) throw new CowError('TYPE', 'Collection input requires create');
        if (depth - 1 + em.depth > maxDepth) throw new CowError('LIMIT', 'Snapshot nesting too deep');
        lastMeta = em;
        return existing;
      }
      const proto = Object.getPrototypeOf(v);
      if (allowCollections && (proto === Set.prototype || proto === Map.prototype)) {
        budget.allocation?.reserve(2);
        seen.set(v, null);
        const result = (proto === Map.prototype ? importMap : importSet)(v, (entry) => visit(entry, depth + 1), this, budget);
        seen.set(v, result);
        lastMeta = this.#meta.get(result)!;
        return result;
      }
      if (array ? proto !== Array.prototype : proto !== Object.prototype && proto !== null)
        throw new CowError('TYPE', 'Unsupported object prototype');
      budget.allocation?.reserve(2); // Active entry and output container.
      let enteredActive = false;
      let out: object;
      let finalMeta: Meta;
      if (array) {
        // Even the smallest key list for an admissible dense array includes
        // every element and length. Additional own keys are known only after reflection.
        let checkedLength: number | undefined;
        if (budget.allocation) {
          checkedLength = ownData(v, 'length', budget, false) as number;
          assertArrayLength(checkedLength, limits);
          budget.allocation.ensure(2 + checkedLength);
        }
        const keys = Reflect.ownKeys(v);
        budget.allocation?.reserve(1 + keys.length);
        budget.spend(keys.length);
        const len = checkedLength ?? (ownData(v, 'length', budget, false) as number);
        assertArrayLength(len, limits);
        if (keys.length !== len + 1) throw new CowError('TYPE', 'Arrays must be dense and have no custom properties');
        budget.allocation?.reserve(len);
        // ownKeys returns a private, dense array whose existing slots accept writes
        // without invoking prototype setters. On V8 it starts HOLEY_ELEMENTS, so convert
        // to a packed array after filling so subsequent spreads/toSpliced stay fast.
        if (len === 0) {
          out = [];
          budget.allocation?.reserve(5);
          finalMeta = emptySize;
        } else {
          const packed: unknown[] | undefined = budget.allocation ? undefined : keys;
          out = packed ?? [];
          if (packed) packed.length = len;
          const meta = emptyMeta(budget);
          meta.arity = len;
          for (let i = 0; i < len; i++) {
            const raw = ownData(v, i, budget);
            let child: Data;
            if (!isObject(raw)) {
              child = addScalarField(raw, meta, 0, budget);
            } else {
              if (!enteredActive) {
                enteredActive = true;
                seen.set(v, null);
              }
              child = visit(raw, depth + 1);
              addMeta(meta, lastMeta, 0, limits);
            }
            if (packed) packed[i] = child;
            else put(out, String(i), child, budget);
          }
          if (isV8 && packed) {
            out = len <= 8192 ? Array.of(...packed) : Array.from(packed, (item) => item);
          }
          finalMeta = meta;
        }
      } else {
        let keys: PropertyKey[];
        if (budget.allocation) {
          keys = Reflect.ownKeys(v);
          budget.allocation.reserve(1 + keys.length);
          budget.spend(keys.length);
          if (keys.length > limits.maxObjectKeys) throw new CowError('LIMIT', 'Too many object keys');
        } else {
          const names = Object.getOwnPropertyNames(v);
          const syms = Object.getOwnPropertySymbols(v);
          budget.spend(names.length + syms.length);
          if (names.length + syms.length > limits.maxObjectKeys) throw new CowError('LIMIT', 'Too many object keys');
          if (syms.length) throw new CowError('KEY', 'Symbol keys are unsupported');
          keys = names;
        }
        // Clear inheritance before installing any caller-supplied field.
        out = typeof __SCOW_V8__ !== 'undefined' && __SCOW_V8__ && keys.length <= 200 ? emptyRecord() : Object.create(null);
        budget.allocation?.reserve(keys.length);
        if (keys.length === 0) {
          budget.allocation?.reserve(5);
          finalMeta = emptySize;
        } else {
          const meta = emptyMeta(budget);
          meta.arity = keys.length;
          const outRec = out as Record<string, unknown>;
          for (let i = 0; i < keys.length; i++) {
            const k = keys[i]!;
            if (typeof k !== 'string') throw new CowError('KEY', 'Symbol keys are unsupported');
            safeKey(k, limits);
            const raw = ownData(v, k, budget);
            let val: Data;
            if (!isObject(raw)) {
              val = addScalarField(raw, meta, k.length, budget);
            } else {
              if (!enteredActive) {
                enteredActive = true;
                seen.set(v, null);
              }
              val = visit(raw, depth + 1);
              addMeta(meta, lastMeta, k.length, limits);
            }
            outRec[k] = val;
          }
          finalMeta = meta;
        }
      }
      this.finish(out, finalMeta, budget);
      budget.allocation?.reserve(1);
      seen.set(v, out);
      lastMeta = finalMeta;
      return out;
    };
    return visit(value, startDepth);
  }
}
