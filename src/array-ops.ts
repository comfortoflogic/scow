import { arrayLength, assertArrayLength, isObject, put, shallow, type Budget, type Meta, type Store } from './data.js';
import { DEFAULT_LIMITS } from './budget.js';
import { findArrayDraft } from './draft-lookup.js';
import type { DraftNode } from './draft-node.js';

declare const __SCOW_V8__: boolean;
const isV8 = typeof __SCOW_V8__ !== 'undefined' && __SCOW_V8__;

const nativePush = Array.prototype.push;
const nativePop = Array.prototype.pop;
const nativeUnshift = Array.prototype.unshift;
const nativeReverse = Array.prototype.reverse;
const nativeFill = Array.prototype.fill;
const nativeCopyWithin = Array.prototype.copyWithin;
const nativeSplice = Array.prototype.splice;
const nativeSort = Array.prototype.sort;
const nativeSlice = Array.prototype.slice;
const copySpliced = Array.prototype.toSpliced as
  | ((this: unknown[], start: number, deleteCount?: number, ...items: unknown[]) => unknown[])
  | undefined;

function canFastArray(node: DraftNode | undefined): node is DraftNode {
  if (!node) return false;
  const { budget } = node.session;
  return (
    !budget.allocation &&
    !budget.signal &&
    budget.limits.maxOperations === DEFAULT_LIMITS.maxOperations &&
    node.arity === arrayLength(node.source)
  );
}

/** Move any cached child proxies into their current indices in copy and clear the
 * cache so an in-place permutation or shift carries live drafts along automatically. */
function flushChildren(node: DraftNode, copy: unknown[]): void {
  if (node.firstChild) {
    copy[node.firstChild.parentIndex] = node.firstChild.proxy;
    node.firstChild = undefined;
  }
  if (node.childArr) {
    const arr = node.childArr;
    for (let i = 0; i < arr.length; i++) {
      const child = arr[i];
      if (child !== undefined) copy[i] = child.proxy;
    }
    arr.length = 0;
    node.childCount = 0;
  }
  if (node.children?.size) {
    for (const [k, child] of node.children) copy[Number(k)] = child.proxy;
    node.children.clear();
  }
}

function clamp(n: number, len: number): number {
  return n < 0 ? Math.max(len + n, 0) : Math.min(n, len);
}

/** Verify that an admitted element is either a scalar or a store-owned node
 * (never a live same-session draft, which still requires resolution at finalize). */
function isOwned(v: unknown, store: Store): boolean {
  return !isObject(v) || store.has(v);
}

/** Compute exact array Meta after inserting a single owned item into a clean array. */
function insertOneMeta(base: readonly unknown[], item: unknown, newLen: number, store: Store, budget: Budget): Meta | undefined {
  if (!isOwned(item, store)) return undefined;
  const before = store.info(base, budget);
  const { limits } = store;
  if (!isObject(item)) {
    const nodes = before.nodes + 1;
    const units = before.units + (typeof item === 'string' ? item.length : 0);
    if (nodes > limits.maxNodes || units > limits.maxStringUnits) return undefined;
    const meta: Meta = { nodes, units, depth: before.depth, arity: newLen };
    if (before.collections) meta.collections = before.collections;
    return meta;
  }
  const itemMeta = store.info(item, budget);
  const nodes = before.nodes + itemMeta.nodes;
  const units = before.units + itemMeta.units;
  const depth = Math.max(before.depth, itemMeta.depth + 1);
  if (nodes > limits.maxNodes || units > limits.maxStringUnits || depth > limits.maxDepth) return undefined;
  const meta: Meta = { nodes, units, depth, arity: newLen };
  const collections = (before.collections ?? 0) + (itemMeta.collections ?? 0);
  if (collections) meta.collections = collections;
  return meta;
}

/** Compute exact array Meta after replacing base[start..start+delCount) with items,
 * or return undefined when a height drop needs a general scan. */
function splicedMeta(
  base: readonly unknown[],
  start: number,
  delCount: number,
  items: readonly unknown[],
  out: readonly unknown[],
  store: Store,
  budget: Budget,
): Meta | undefined {
  for (let i = 0; i < items.length; i++) {
    if (!isOwned(items[i], store)) return undefined;
  }
  const before = store.info(base, budget);
  const { limits } = store;
  let nodes = before.nodes;
  let units = before.units;
  let collections = before.collections ?? 0;
  let depth = out.length ? before.depth : 1;
  let droppedMax = false;
  for (let i = 0; i < delCount; i++) {
    const rm = store.info(base[start + i], budget);
    nodes -= rm.nodes;
    units -= rm.units;
    collections -= rm.collections ?? 0;
    if (rm.depth > 0 && rm.depth + 1 === before.depth) droppedMax = true;
  }
  for (let i = 0; i < items.length; i++) {
    const item = store.info(items[i], budget);
    nodes += item.nodes;
    units += item.units;
    collections += item.collections ?? 0;
    if (item.depth + 1 > depth) depth = item.depth + 1;
  }
  // Never throw aggregate limit errors mid-recipe; let finalize check the final graph.
  if (nodes > limits.maxNodes || units > limits.maxStringUnits || depth > limits.maxDepth) return undefined;
  if (droppedMax && out.length && depth === before.depth) {
    // One surviving witness reaching the old maximum proves the height did not drop.
    if (store.info(out[0], budget).depth + 1 !== before.depth) return undefined;
  }
  const meta: Meta = { nodes, units, depth, arity: out.length };
  if (collections) meta.collections = collections;
  return meta;
}

export function makeArrayOps() {
  return {
    push(this: object): number {
      const node = findArrayDraft(this);
      if (!canFastArray(node) || arguments.length > 1) return Reflect.apply(nativePush, this, arguments);
      const { session } = node;
      session.check();
      const len = node.arity;
      if (arguments.length === 0) return len;
      const newLen = len + 1;
      assertArrayLength(newLen, session.store.limits);
      const item = session.normalize(arguments[0]);
      const clean = !node.dirty && !node.copy && !node.hasChildren;
      if (clean && (isV8 || copySpliced)) {
        session.mark(node);
        session.budget.spend(2 + len);
        const b = node.base as unknown[];
        // On V8, unfrozen packed arrays take toSpliced's single-copy fast path;
        // frozen arrays use spread to avoid V8's frozen-elements slow path.
        const copy = isV8
          ? Object.isFrozen(b) || !copySpliced
            ? [...b, item]
            : copySpliced.call(b, len, 0, item)
          : copySpliced!.call(b, len, 0, item);
        node.copy = copy;
        node.arity = newLen;
        node.verifiedMeta = insertOneMeta(b, item, newLen, session.store, session.budget);
        return newLen;
      }
      if (node.pendingKey !== undefined) node.materialize();
      const copy = session.dirty(node) as unknown[];
      put(copy, String(len), item, session.budget);
      node.arity = newLen;
      return newLen;
    },

    pop(this: object): unknown {
      const node = findArrayDraft(this);
      if (!canFastArray(node)) return Reflect.apply(nativePop, this, arguments);
      const { session } = node;
      session.check();
      const len = node.arity;
      if (len === 0) return undefined;
      const last = len - 1;
      const clean = !node.dirty && !node.copy;
      if (clean) {
        const b = node.base as readonly unknown[];
        const rawLast = b[last];
        const removed = isObject(rawLast) ? session.read(node, String(last)) : rawLast;
        session.mark(node);
        let copy: unknown[];
        if (isV8) {
          session.budget.spend(1 + len);
          if (Object.isFrozen(b)) {
            copy = [...b];
            copy.length = last;
          } else {
            copy = nativeSlice.call(b, 0, last);
          }
        } else {
          copy = shallow(b, session.budget, len) as unknown[];
          copy.length = last;
        }
        node.copy = copy;
        node.arity = last;
        if (isObject(rawLast)) node.forget(String(last));
        if (!node.hasChildren) {
          if (!isObject(rawLast)) {
            const before = session.store.info(b, session.budget);
            const units = before.units - (typeof rawLast === 'string' ? rawLast.length : 0);
            const meta: Meta = { nodes: before.nodes - 1, units, depth: last ? before.depth : 1, arity: last };
            if (before.collections) meta.collections = before.collections;
            node.verifiedMeta = meta;
          } else {
            node.removedIndex = last;
          }
        }
        return removed;
      }
      const key = String(last);
      const removed = session.read(node, key);
      if (node.pendingKey !== undefined) node.materialize();
      const copy = session.dirty(node) as unknown[];
      copy.length = last;
      node.arity = last;
      node.forget(key);
      return removed;
    },

    unshift(this: object): number {
      const node = findArrayDraft(this);
      if (!canFastArray(node) || arguments.length > 1) return Reflect.apply(nativeUnshift, this, arguments);
      const { session } = node;
      session.check();
      const len = node.arity;
      if (arguments.length === 0) return len;
      const newLen = len + 1;
      assertArrayLength(newLen, session.store.limits);
      const item = session.normalize(arguments[0]);
      const clean = !node.dirty && !node.copy && !node.hasChildren;
      if (clean && copySpliced) {
        session.mark(node);
        session.budget.spend(1 + newLen);
        // Unfreezing via spread before toSpliced avoids V8's frozen-elements slow path
        // while keeping CreateDataPropertyOrThrow semantics. Unfrozen packed arrays run directly.
        const b = node.base as unknown[];
        const src = isV8 && Object.isFrozen(b) ? [...b] : b;
        const copy = copySpliced.call(src, 0, 0, item);
        node.copy = copy;
        node.arity = newLen;
        node.verifiedMeta = insertOneMeta(node.base as readonly unknown[], item, newLen, session.store, session.budget);
        return newLen;
      }
      if (node.pendingKey !== undefined) node.materialize();
      const copy = session.dirty(node) as unknown[];
      flushChildren(node, copy);
      session.budget.spend(newLen);
      if (copySpliced) node.copy = copySpliced.call(copy, 0, 0, item);
      else nativeUnshift.call(copy, item);
      node.arity = newLen;
      return newLen;
    },

    reverse(this: object): object {
      const node = findArrayDraft(this);
      if (!canFastArray(node)) return Reflect.apply(nativeReverse, this, arguments);
      const { session } = node;
      session.check();
      const len = node.arity;
      if (len <= 1) return this;
      session.budget.spend(len);
      const clean = !node.dirty && !node.copy && !node.hasChildren;
      if (clean) {
        const b = node.base as readonly unknown[];
        let diff = false;
        for (let i = 0, half = len >>> 1; i < half; i++) {
          if (!Object.is(b[i], b[len - 1 - i])) {
            diff = true;
            break;
          }
        }
        if (!diff) return this;
        session.mark(node);
        const copy = shallow(node.base, session.budget, len) as unknown[];
        nativeReverse.call(copy);
        node.copy = copy;
        node.verifiedMeta = session.store.info(node.base, session.budget);
        return this;
      }
      if (node.pendingKey !== undefined) node.materialize();
      const copy = session.dirty(node) as unknown[];
      flushChildren(node, copy);
      nativeReverse.call(copy);
      return this;
    },

    fill(this: object, value: unknown, start?: number, end?: number): object {
      const node = findArrayDraft(this);
      if (
        !canFastArray(node) ||
        arguments.length > 3 ||
        (start !== undefined && !Number.isInteger(start)) ||
        (end !== undefined && !Number.isInteger(end))
      ) {
        return Reflect.apply(nativeFill, this, arguments);
      }
      const { session } = node;
      session.check();
      const len = node.arity;
      const from = start === undefined ? 0 : clamp(start, len);
      const to = end === undefined ? len : clamp(end, len);
      if (from >= to) return this;
      const normalized = session.normalize(value);
      const count = to - from;
      session.budget.spend(count);
      const clean = !node.dirty && !node.copy && !node.hasChildren;
      if (clean) {
        const b = node.base as readonly unknown[];
        let diff = false;
        for (let i = from; i < to; i++) {
          if (!Object.is(b[i], normalized)) {
            diff = true;
            break;
          }
        }
        if (!diff) return this;
        session.mark(node);
        const copy = shallow(node.base, session.budget, len) as unknown[];
        for (let i = from; i < to; i++) copy[i] = normalized;
        node.copy = copy;
        const before = session.store.info(b, session.budget);
        if (before.depth === 1 && before.units === 0 && typeof normalized === 'number') {
          node.verifiedMeta = before;
        } else if (count <= 16 && isOwned(normalized, session.store)) {
          const itemMeta = session.store.info(normalized, session.budget);
          let nodes = before.nodes;
          let units = before.units;
          let collections = before.collections ?? 0;
          let droppedMax = false;
          for (let i = from; i < to; i++) {
            const rm = session.store.info(b[i], session.budget);
            nodes -= rm.nodes;
            units -= rm.units;
            collections -= rm.collections ?? 0;
            if (rm.depth > 0 && rm.depth + 1 === before.depth) droppedMax = true;
          }
          const depth = Math.max(before.depth, itemMeta.depth + 1);
          nodes += count * itemMeta.nodes;
          units += count * itemMeta.units;
          collections += count * (itemMeta.collections ?? 0);
          const { limits } = session.store;
          if (nodes <= limits.maxNodes && units <= limits.maxStringUnits && depth <= limits.maxDepth) {
            if (
              !droppedMax ||
              itemMeta.depth + 1 >= before.depth ||
              (from > 0 && session.store.info(b[0], session.budget).depth + 1 === before.depth)
            ) {
              const meta: Meta = { nodes, units, depth, arity: len };
              if (collections) meta.collections = collections;
              node.verifiedMeta = meta;
            }
          }
        }
        return this;
      }
      if (node.pendingKey !== undefined) node.materialize();
      const copy = session.dirty(node) as unknown[];
      for (let i = from; i < to; i++) {
        node.forget(String(i));
        copy[i] = normalized;
      }
      return this;
    },

    copyWithin(this: object, target: number, start: number, end?: number): object {
      const node = findArrayDraft(this);
      if (
        !canFastArray(node) ||
        arguments.length < 2 ||
        arguments.length > 3 ||
        !Number.isInteger(target) ||
        !Number.isInteger(start) ||
        (end !== undefined && !Number.isInteger(end))
      ) {
        return Reflect.apply(nativeCopyWithin, this, arguments);
      }
      const { session } = node;
      session.check();
      const len = node.arity;
      const to = clamp(target, len);
      const from = clamp(start, len);
      const fin = end === undefined ? len : clamp(end, len);
      const count = Math.min(fin - from, len - to);
      if (count <= 0 || from === to) return this;
      session.budget.spend(count);
      const clean = !node.dirty && !node.copy && !node.hasChildren;
      if (clean) {
        const b = node.base as readonly unknown[];
        let diff = false;
        for (let i = 0; i < count; i++) {
          if (!Object.is(b[to + i], b[from + i])) {
            diff = true;
            break;
          }
        }
        if (!diff) return this;
        session.mark(node);
        const copy = shallow(node.base, session.budget, len) as unknown[];
        nativeCopyWithin.call(copy, to, from, fin);
        node.copy = copy;
        const before = session.store.info(b, session.budget);
        if (before.depth === 1 && before.units === 0) {
          node.verifiedMeta = before;
        } else if (count <= 16) {
          let nodes = before.nodes;
          let units = before.units;
          let collections = before.collections ?? 0;
          let depth = before.depth;
          let droppedMax = false;
          for (let i = 0; i < count; i++) {
            const rm = session.store.info(b[to + i], session.budget);
            const ad = session.store.info(b[from + i], session.budget);
            if (rm !== ad) {
              nodes += ad.nodes - rm.nodes;
              units += ad.units - rm.units;
              collections += (ad.collections ?? 0) - (rm.collections ?? 0);
              if (ad.depth + 1 > depth) depth = ad.depth + 1;
              if (rm.depth > 0 && rm.depth + 1 === before.depth && ad.depth < rm.depth) droppedMax = true;
            }
          }
          const { limits } = session.store;
          if (nodes <= limits.maxNodes && units <= limits.maxStringUnits && depth <= limits.maxDepth) {
            if (!droppedMax || depth > before.depth || session.store.info(copy[0], session.budget).depth + 1 === before.depth) {
              const meta: Meta = { nodes, units, depth, arity: len };
              if (collections) meta.collections = collections;
              node.verifiedMeta = meta;
            }
          }
        }
        return this;
      }
      if (node.pendingKey !== undefined) node.materialize();
      const copy = session.dirty(node) as unknown[];
      flushChildren(node, copy);
      nativeCopyWithin.call(copy, to, from, fin);
      return this;
    },

    sort(this: object, compareFn?: (a: unknown, b: unknown) => number): object {
      const node = findArrayDraft(this);
      if (
        !canFastArray(node) ||
        (compareFn !== undefined && typeof compareFn !== 'function') ||
        node.dirty ||
        node.copy ||
        node.hasChildren
      ) {
        return Reflect.apply(nativeSort, this, arguments);
      }
      const { session } = node;
      const baseMeta = session.store.info(node.base, session.budget);
      // Only a clean primitive array has no child drafts that compareFn could observe or mutate.
      if (baseMeta.depth > 1) return Reflect.apply(nativeSort, this, arguments);
      session.check();
      const len = node.arity;
      if (len <= 1) return this;
      session.mark(node);
      const copy = shallow(node.base, session.budget, len) as unknown[];
      node.copy = copy;
      node.verifiedMeta = baseMeta;
      session.budget.spend(len * Math.ceil(Math.log2(len)));
      try {
        nativeSort.call(copy, compareFn);
      } catch (error) {
        node.verifiedMeta = undefined;
        throw error;
      }
      // If compareFn did not mutate this draft re-entrantly, check for a no-op sort.
      if (node.verifiedMeta === baseMeta) {
        const b = node.base as readonly unknown[];
        let diff = false;
        for (let i = 0; i < len; i++) {
          if (!Object.is(b[i], copy[i])) {
            diff = true;
            break;
          }
        }
        if (!diff) node.verifiedMeta = undefined;
      }
      return this;
    },

    splice(this: object, start: number, deleteCount?: number): unknown[] {
      const node = findArrayDraft(this);
      if (
        !canFastArray(node) ||
        !copySpliced ||
        arguments.length === 0 ||
        arguments.length > 3 ||
        !Number.isInteger(start) ||
        (arguments.length >= 2 && !Number.isInteger(deleteCount))
      ) {
        return Reflect.apply(nativeSplice, this, arguments);
      }
      const { session } = node;
      session.check();
      const len = node.arity;
      const actualStart = clamp(start, len);
      const actualDelete = arguments.length === 1 ? len - actualStart : Math.min(Math.max(deleteCount!, 0), len - actualStart);
      const insertCount = Math.max(0, arguments.length - 2);
      const newLen = len - actualDelete + insertCount;
      assertArrayLength(newLen, session.store.limits);
      const items: unknown[] = [];
      for (let i = 0; i < insertCount; i++) items.push(session.normalize(arguments[2 + i]));
      const clean = !node.dirty && !node.copy;
      const b = node.base as readonly unknown[];
      let removed: unknown[];
      if (clean && actualDelete === 1 && !isObject(b[actualStart])) {
        removed = [b[actualStart]];
      } else {
        removed = [];
        for (let i = 0; i < actualDelete; i++) removed.push(session.read(node, String(actualStart + i)));
      }
      if (actualDelete === 0 && insertCount === 0) return removed;
      session.budget.spend(len + insertCount);
      if (clean && actualDelete === 1 && insertCount === 1 && Object.is(b[actualStart], items[0])) {
        // Replacing a slot with its exact base value detaches any cached child without copying.
        if (isObject(b[actualStart])) node.forget(String(actualStart));
        return removed;
      }
      if (clean) {
        let copy: unknown[];
        if (isV8 && actualDelete === 1 && insertCount === 1) {
          copy = Object.isFrozen(b) ? [...b] : nativeSlice.call(b, 0);
          copy[actualStart] = items[0];
        } else {
          const src = isV8 && Object.isFrozen(b) ? [...b] : (b as unknown[]);
          copy =
            insertCount === 0
              ? copySpliced.call(src, actualStart, actualDelete)
              : insertCount === 1
                ? copySpliced.call(src, actualStart, actualDelete, items[0])
                : copySpliced.call(src, actualStart, actualDelete, ...items);
        }
        session.mark(node);
        node.copy = copy;
        node.arity = newLen;
        for (let i = 0; i < actualDelete; i++) {
          if (isObject(b[actualStart + i])) node.forget(String(actualStart + i));
        }
        const hasChildren = node.hasChildren;
        if (!hasChildren) {
          if (actualDelete === 1 && insertCount === 0) node.removedIndex = actualStart;
          else if (actualDelete === 0 && insertCount === 1) {
            node.verifiedMeta = insertOneMeta(b, items[0], newLen, session.store, session.budget);
          } else if (actualDelete <= 16 && insertCount <= 16) {
            node.verifiedMeta = splicedMeta(b, actualStart, actualDelete, items, copy, session.store, session.budget);
          }
        } else {
          const delta = insertCount - actualDelete;
          const tailStart = actualStart + actualDelete;
          if (delta !== 0) {
            if (node.firstChild && node.firstChild.parentIndex >= tailStart) {
              copy[node.firstChild.parentIndex + delta] = node.firstChild.proxy;
              node.firstChild = undefined;
            }
            if (node.childArr) {
              const arr = node.childArr;
              for (let i = tailStart; i < arr.length; i++) {
                const child = arr[i];
                if (child === undefined) continue;
                copy[i + delta] = child.proxy;
                arr[i] = undefined;
                node.childCount--;
              }
            }
            if (node.children?.size) {
              for (const [k, child] of node.children) {
                const from = Number(k);
                if (from < tailStart) continue;
                copy[from + delta] = child.proxy;
                node.children.delete(k);
              }
            }
          }
        }
        return removed;
      }
      if (node.pendingKey !== undefined) node.materialize();
      const copy = session.dirty(node) as unknown[];
      flushChildren(node, copy);
      node.copy =
        insertCount === 0
          ? copySpliced.call(copy, actualStart, actualDelete)
          : insertCount === 1
            ? copySpliced.call(copy, actualStart, actualDelete, items[0])
            : copySpliced.call(copy, actualStart, actualDelete, ...items);
      node.arity = newLen;
      return removed;
    },
  };
}
