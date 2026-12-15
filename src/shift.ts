import { arrayLength, isObject } from './data.js';
import { findArrayDraft } from './draft-lookup.js';
import type { DraftNode } from './draft-node.js';

import { makeArrayOps } from './array-ops.js';

const nativeShift = Array.prototype.shift;
const nativeIndexOf = Array.prototype.indexOf;
const nativePush = Array.prototype.push;
const nativePop = Array.prototype.pop;
const nativeUnshift = Array.prototype.unshift;
const nativeReverse = Array.prototype.reverse;
const nativeFill = Array.prototype.fill;
const nativeCopyWithin = Array.prototype.copyWithin;
const nativeSplice = Array.prototype.splice;
const nativeSort = Array.prototype.sort;

const fastOps = makeArrayOps();

const methods = {
  indexOf(this: object, needle: unknown): number {
    const node = findArrayDraft(this);
    if (node && arguments.length <= 1 && !node.dirty) {
      const { budget, store } = node.session;
      // Only a clean scalar array has no nested drafts or observable callbacks.
      // A caller can borrow this wrapper, so check the actual receiver's controls.
      if (!budget.signal && !budget.allocation && budget.covers(1 + 2 * node.arity) && store.info(node.base, budget).depth === 1) {
        const found = nativeIndexOf.call(node.base, needle);
        budget.spend(1 + 2 * (found === -1 ? node.arity : found + 1));
        return found;
      }
    }
    return Reflect.apply(nativeIndexOf, this, arguments);
  },
  shift(this: object): unknown {
    const node = findArrayDraft(this);
    if (!node || node.session.budget.allocation || node.session.budget.signal || node.arity !== arrayLength(node.source)) {
      return nativeShift.call(this);
    }
    return node.session.shift(node);
  },
  ...fastOps,
};

export function arrayFastMethod(node: DraftNode, key: string): Function | undefined {
  const { allocation, signal } = node.session.budget;
  switch (key) {
    case 'shift':
      return allocation || signal ? nativeShift : methods.shift;
    case 'indexOf':
      return allocation || signal ? nativeIndexOf : methods.indexOf;
    case 'splice':
      return allocation || signal ? nativeSplice : methods.splice;
    case 'push':
      return allocation || signal ? nativePush : methods.push;
    case 'pop':
      return allocation || signal ? nativePop : methods.pop;
    case 'unshift':
      return allocation || signal ? nativeUnshift : methods.unshift;
    case 'reverse':
      return allocation || signal ? nativeReverse : methods.reverse;
    case 'fill':
      return allocation || signal ? nativeFill : methods.fill;
    case 'copyWithin':
      return allocation || signal ? nativeCopyWithin : methods.copyWithin;
    case 'sort':
      return allocation || signal ? nativeSort : methods.sort;
    default:
      return undefined;
  }
}

/** All destinations are existing own slots in a private dense array. Children
 * already handed to the recipe travel as proxies. A removed child has no live
 * edge unless the recipe explicitly reattaches it. */
export function shiftDense(node: DraftNode, dirty: (node: DraftNode, start: number) => object): unknown {
  const session = node.session;
  session.check();
  if (node.arity === 0) return undefined;
  session.budget.spend(node.arity);
  const clean = !node.dirty && !node.copy && node.pendingKey === undefined;
  const hadChildrenBefore = node.hasChildren;
  const b = node.base as readonly unknown[];
  const raw0 = clean ? b[0] : undefined;
  if (clean && !isObject(raw0)) {
    const copy = dirty(node, 1) as unknown[];
    if (hadChildrenBefore) {
      if (node.firstChild) {
        const index = node.firstChild.parentIndex;
        if (index > 0) copy[index - 1] = node.firstChild.proxy;
        node.firstChild = undefined;
      }
      if (node.childArr) {
        const arr = node.childArr;
        for (let i = 1; i < arr.length; i++) {
          const child = arr[i];
          if (child !== undefined) copy[i - 1] = child.proxy;
        }
        arr.length = 0;
        node.childCount = 0;
      }
      if (node.children) {
        for (const [key, child] of node.children) {
          const index = Number(key);
          if (index > 0) copy[index - 1] = child.proxy;
        }
        node.children.clear();
      }
    }
    const newLen = --node.arity;
    node.shifts = 1;
    if (!hadChildrenBefore) {
      const before = node.baseMeta ?? session.store.info(node.base, session.budget);
      const u = typeof raw0 === 'string' ? raw0.length : 0;
      node.verifiedMeta = before.collections
        ? {
            nodes: before.nodes - 1,
            depth: newLen ? before.depth : 1,
            units: before.units - u,
            arity: newLen,
            collections: before.collections,
          }
        : { nodes: before.nodes - 1, depth: newLen ? before.depth : 1, units: before.units - u, arity: newLen };
    }
    return raw0;
  }
  const removed = session.read(node, '0');
  const existing = node.pendingKey === undefined ? node.copy : node.materialize();
  const copy = dirty(node, existing ? 0 : 1) as unknown[];
  if (existing) nativeShift.call(copy);
  if (node.firstChild) {
    const index = node.firstChild.parentIndex;
    if (index > 0) copy[index - 1] = node.firstChild.proxy;
    node.firstChild = undefined;
  }
  if (node.childArr) {
    const arr = node.childArr;
    for (let i = 1; i < arr.length; i++) {
      const child = arr[i];
      if (child !== undefined) copy[i - 1] = child.proxy;
    }
    arr.length = 0;
    node.childCount = 0;
  }
  if (node.children) {
    for (const [key, child] of node.children) {
      const index = Number(key);
      if (index > 0) copy[index - 1] = child.proxy;
    }
    node.children.clear();
  }
  node.arity--;
  node.shifts = (node.shifts ?? 0) + 1;
  // When no surviving slots had children before shift, the shifted copy holds
  // only owned elements and O(1) removal metadata can summarize it at commit.
  if (clean && !hadChildrenBefore) node.removedIndex = 0;
  return removed;
}
