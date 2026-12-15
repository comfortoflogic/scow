import type { Budget, Meta, Store } from './data.js';
import { addMeta, arrayLength, assertArrayLength, emptyMeta, isObject, readOwn, shallow } from './data.js';
import type { DraftNode } from './draft-node.js';
import { CowError, type Limits } from './types.js';
import { finishField, finishNumberFields } from './share-field.js';
import { finishScalarPath } from './finish-number.js';

/** Later writes clear the index. Children read after the splice can still carry edits,
 * so the caller checks their cache before using the owned base's totals. */
function summarizeRemoval(n: DraftNode, index: number, out: unknown[], meta: Meta, store: Store, budget: Budget): boolean {
  const before = store.info(n.base, budget);
  const removed = store.info((n.base as unknown[])[index], budget);
  // When the removed branch reached the old maximum, one equally deep survivor
  // proves the height. A shorter witness leaves the general traversal to determine it.
  if (out.length && removed.depth > 0 && removed.depth + 1 === before.depth && store.info(out[0], budget).depth !== removed.depth)
    return false;
  meta.depth = out.length ? before.depth : 1;
  meta.nodes = before.nodes - removed.nodes;
  meta.units = before.units - removed.units;
  const collections = (before.collections ?? 0) - (removed.collections ?? 0);
  if (collections) meta.collections = collections;
  return true;
}

/** One deleted key from a clean record with no live children. Same witness
 * proof as summarizeRemoval: one surviving sibling at the removed height
 * proves the record height is unchanged. */
function summarizeRecordRemoval(n: DraftNode, key: string, meta: Meta, store: Store, budget: Budget): boolean {
  const before = n.baseMeta ?? store.info(n.base, budget);
  const removed = store.info((n.base as Record<string, unknown>)[key], budget);
  if (n.arity > 0 && removed.depth > 0 && removed.depth + 1 === before.depth) {
    let witness = false;
    // Enumerate n.base (which already has a cached EnumCache from the copy) instead of out.
    for (const k in n.base) {
      if (k === key) continue;
      witness = store.info((n.base as Record<string, unknown>)[k], budget).depth === removed.depth;
      break;
    }
    if (!witness) return false;
  }
  budget.spend(before.arity + n.arity + 1);
  meta.depth = n.arity ? before.depth : 1;
  meta.nodes = before.nodes - removed.nodes;
  meta.units = before.units - removed.units - key.length;
  const collections = (before.collections ?? 0) - (removed.collections ?? 0);
  if (collections) meta.collections = collections;
  return true;
}

/** Resolve live draft edges, reject cycles, and publish only complete
 * nodes. A clean root can return its original snapshot immediately. */
export function finalize(root: DraftNode, store: Store, budget: Budget, withPatches: boolean): object {
  if (!root.dirty) {
    budget.spend(); // Keep the original root-visit charge for a read-only recipe.
    return root.base;
  }
  if (!withPatches && !root.session.allowCollections && !budget.signal && !budget.allocation) {
    const result = finishScalarPath(root, store, budget);
    if (result !== undefined) return result;
  }
  budget.allocation?.reserve(2); // Keep the published logical allowance for traversal bookkeeping.
  return visitNode(root, 1, store, budget, store.limits, withPatches);
}

function visitNode(n: DraftNode, depth: number, store: Store, budget: Budget, limits: Readonly<Limits>, withPatches: boolean): object {
  budget.spend();
  if (depth > limits.maxDepth) throw new CowError('LIMIT', 'Result nesting too deep');
  if (!n.dirty) return n.base;
  const cached = n.published;
  if (cached === null) throw new CowError('CYCLE', 'Cyclic draft graph');
  if (cached) return cached;
  budget.allocation?.reserve(1);
  n.published = null;
  if (n.collection) {
    const out = n.collection.finish(
      (key, raw) => {
        const child = isObject(raw) ? (n.child(key) ?? n.session.stateOf(raw)) : undefined;
        return child ? visitNode(child, depth + 1, store, budget, limits, withPatches) : raw;
      },
      withPatches,
      (child) => visitNode(child, depth + 1, store, budget, limits, withPatches),
    );
    budget.allocation?.reserve(1);
    n.published = out;
    return out;
  }
  // A scalar can revert, and a once-dirty child can detach or revert.
  // Inspect just the live draft edges before paying for an ancestor copy.
  if (!n.copy) {
    const arr = n.array;
    const baseRec = n.base as Record<string, unknown>;
    const baseArr = n.base as unknown[];
    let changedKey: string | undefined,
      after: unknown,
      multiple = false;
    if (n.pendingKey !== undefined) {
      const pk = n.pendingKey;
      const pv = n.pendingValue;
      if (!Object.is(arr ? baseArr[Number(pk)] : baseRec[pk], pv)) {
        changedKey = pk;
        after = pv;
      }
    }
    if (n.extra) {
      for (const key in n.extra) {
        budget.spend();
        const ev = n.extra[key];
        if (!Object.is(arr ? baseArr[Number(key)] : baseRec[key], ev)) {
          if (changedKey !== undefined) {
            multiple = true;
            break;
          }
          changedKey = key;
          after = ev;
        }
      }
    }
    for (let child = n.dirtyChild; !multiple && child; child = child.nextDirty) {
      budget.spend();
      const key = child.parentKey!;
      if ((arr ? n.childAt(child.parentIndex, key) : n.child(key)) === child) {
        const cv = visitNode(child, depth + 1, store, budget, limits, withPatches);
        if (!Object.is(arr ? baseArr[child.parentIndex] : baseRec[key], cv)) {
          if (changedKey !== undefined) multiple = true;
          else {
            changedKey = key;
            after = cv;
          }
        }
      }
    }
    if (multiple) {
      if (!withPatches && !n.session.allowCollections && !budget.signal && !budget.allocation && n.extra) {
        const out = finishNumberFields(n, store, budget);
        if (out) return (n.published = out);
      }
      // Without a copy, pendingKey, extra, and live dirtyChild entries are
      // strictly disjoint existing edges of n.base; untouched slots stay shared.
      const baseMeta = n.baseMeta ?? store.info(n.base, budget);
      const out = shallow(n.base, budget, baseMeta.arity);
      const outRec = out as Record<string, unknown>;
      const outArr = out as unknown[];
      let nodes = baseMeta.nodes;
      let units = baseMeta.units;
      let collections = baseMeta.collections ?? 0;
      let maxDepth = baseMeta.depth;
      let shrankMax = false;
      if (n.pendingKey !== undefined) {
        const k = n.pendingKey;
        const idx = arr ? Number(k) : 0;
        const before = arr ? baseArr[idx] : baseRec[k];
        const value = n.pendingValue;
        if (!Object.is(before, value)) {
          if (arr) outArr[idx] = value;
          else outRec[k] = value;
          if (!isObject(before)) {
            if (typeof before === 'string') units -= before.length;
            if (typeof value === 'string') units += value.length;
          } else {
            const old = store.info(before, budget);
            if (old.depth + 1 === baseMeta.depth) shrankMax = true;
            nodes += 1 - old.nodes;
            units += (typeof value === 'string' ? value.length : 0) - old.units;
            collections -= old.collections ?? 0;
          }
        }
      }
      if (n.extra) {
        for (const k in n.extra) {
          budget.spend();
          const idx = arr ? Number(k) : 0;
          const before = arr ? baseArr[idx] : baseRec[k];
          const value = n.extra[k];
          if (!Object.is(before, value)) {
            if (arr) outArr[idx] = value;
            else outRec[k] = value;
            if (!isObject(before)) {
              if (typeof before === 'string') units -= before.length;
              if (typeof value === 'string') units += value.length;
            } else {
              const old = store.info(before, budget);
              if (old.depth + 1 === baseMeta.depth) shrankMax = true;
              nodes += 1 - old.nodes;
              units += (typeof value === 'string' ? value.length : 0) - old.units;
              collections -= old.collections ?? 0;
            }
          }
        }
      }
      let unvisitedDirty = 0;
      for (let child = n.dirtyChild; child; child = child.nextDirty) {
        const k = child.parentKey!;
        if ((arr ? n.childAt(child.parentIndex, k) : n.child(k)) !== child) continue;
        let nextVal: object;
        if (child.published) {
          nextVal = child.published;
        } else {
          unvisitedDirty++;
          nextVal = visitNode(child, depth + 1, store, budget, limits, withPatches);
        }
        const idx = child.parentIndex;
        const before = arr ? baseArr[idx] : baseRec[k];
        if (!Object.is(before, nextVal)) {
          if (arr) outArr[idx] = nextVal;
          else outRec[k] = nextVal;
          const old = isObject(before) ? store.info(before, budget) : undefined;
          const next = store.info(nextVal, budget);
          if (old !== next) {
            const oldDepth = old?.depth ?? 0;
            const nextDepth = next.depth;
            if (nextDepth < oldDepth && oldDepth + 1 === baseMeta.depth) shrankMax = true;
            if (nextDepth + 1 > maxDepth) maxDepth = nextDepth + 1;
            nodes += next.nodes - (old?.nodes ?? 1);
            units += next.units - (old?.units ?? (typeof before === 'string' ? before.length : 0));
            collections += (next.collections ?? 0) - (old?.collections ?? 0);
          }
        }
      }
      if (shrankMax && maxDepth === baseMeta.depth) {
        let d = 1;
        if (arr) {
          const a = out as unknown[];
          for (let i = 0; i < a.length; i++) {
            const v = a[i];
            if (isObject(v)) {
              const cd = store.info(v, budget).depth + 1;
              if (cd > d) {
                d = cd;
                if (d >= baseMeta.depth) break;
              }
            }
          }
        } else {
          for (const k in out) {
            const v = (out as Record<string, unknown>)[k];
            if (isObject(v)) {
              const cd = store.info(v, budget).depth + 1;
              if (cd > d) {
                d = cd;
                if (d >= baseMeta.depth) break;
              }
            }
          }
        }
        maxDepth = d;
      }
      if (nodes > limits.maxNodes || units > limits.maxStringUnits || maxDepth > limits.maxDepth) {
        throw new CowError('LIMIT', 'Snapshot size/depth limit exceeded');
      }
      // Preserve the general scan's work charge: key/slot scan plus one visit
      // for every attached child whose visit() did not run in the loop above.
      budget.spend((arr ? baseMeta.arity : 2 * baseMeta.arity) + 1 + n.attachedCount - unvisitedDirty);
      const size: Meta =
        nodes === baseMeta.nodes && units === baseMeta.units && maxDepth === baseMeta.depth && collections === (baseMeta.collections ?? 0)
          ? baseMeta
          : collections
            ? { nodes, depth: maxDepth, units, arity: baseMeta.arity, collections }
            : { nodes, depth: maxDepth, units, arity: baseMeta.arity };
      const result = store.finish(out, size, budget);
      budget.allocation?.reserve(1);
      n.published = result;
      return result;
    }
    const result =
      changedKey === undefined
        ? n.base
        : finishField(n, changedKey, arr ? baseArr[Number(changedKey)] : baseRec[changedKey], after, store, budget);
    if (result !== undefined) {
      if (withPatches && changedKey !== undefined) {
        (n.session.verifiedFields ??= new WeakMap()).set(result, { base: n.base, key: changedKey });
      }
      n.published = result;
      return result;
    }
  }
  const out = n.copy ?? n.materialize();
  let meta: Meta;
  let same: boolean;
  if (n.array) {
    const len = arrayLength(out);
    assertArrayLength(len, limits);
    if (n.arity !== len) throw new CowError('TYPE', 'Sparse result array');
    budget.spend(len + 1);
    const a = out as unknown[],
      b = n.base as readonly unknown[];
    if (n.verifiedMeta !== undefined && !n.hasChildren) {
      if (withPatches && n.shifts === 1 && b.length - len === 1 && (!len || !Object.is(a[0], b[0]))) {
        (n.session.verifiedShifts ??= new WeakMap()).set(out, n.base);
      }
      const result = store.finish(out, n.verifiedMeta, budget);
      budget.allocation?.reserve(1);
      n.published = result;
      return result;
    }
    meta = emptyMeta(budget);
    meta.arity = n.arity;
    same = len === b.length;
    const offset = n.shifts ?? 0;
    let shifted = withPatches && offset > 0 && b.length - len === offset;
    let summarized = false;
    if (n.removedIndex !== undefined) {
      let ok = true;
      let deltaNodes = 0;
      let deltaUnits = 0;
      let deltaCollections = 0;
      let maxChildDepth = 0;
      let anyChildChanged = false;
      const before = n.baseMeta ?? store.info(n.base, budget);
      if (n.hasChildren) {
        // Any direct write after removedIndex clears it, so only live dirtyChild
        // edits can modify elements of a[]. Resolve them in O(dirty) before summarizing.
        for (let child = n.dirtyChild; child; child = child.nextDirty) {
          const idx = child.parentIndex;
          if (idx < 0 || idx >= len || n.childAt(idx, child.parentKey!) !== child) continue;
          const nextVal = visitNode(child, depth + 1, store, budget, limits, withPatches);
          const prevVal = a[idx];
          if (!Object.is(prevVal, nextVal)) {
            a[idx] = nextVal;
            anyChildChanged = true;
            const oldInfo = store.info(prevVal, budget);
            const nextInfo = store.info(nextVal, budget);
            if (oldInfo !== nextInfo) {
              deltaNodes += nextInfo.nodes - oldInfo.nodes;
              deltaUnits += nextInfo.units - oldInfo.units;
              deltaCollections += (nextInfo.collections ?? 0) - (oldInfo.collections ?? 0);
              if (nextInfo.depth > maxChildDepth) maxChildDepth = nextInfo.depth;
              if (nextInfo.depth < oldInfo.depth && oldInfo.depth + 1 === before.depth) ok = false;
            }
          }
        }
      }
      if (ok && summarizeRemoval(n, n.removedIndex, a, meta, store, budget)) {
        meta.nodes += deltaNodes;
        meta.units += deltaUnits;
        const collections = (meta.collections ?? 0) + deltaCollections;
        if (collections) meta.collections = collections;
        else delete meta.collections;
        if (maxChildDepth + 1 > meta.depth) meta.depth = maxChildDepth + 1;
        if (meta.nodes > limits.maxNodes || meta.units > limits.maxStringUnits || meta.depth > limits.maxDepth) {
          throw new CowError('LIMIT', 'Snapshot size/depth limit exceeded');
        }
        if (anyChildChanged) shifted = false;
        summarized = true;
      }
    }
    if (!summarized) {
      const hasChildren = n.hasChildren;
      for (let i = 0; i < len; i++) {
        const raw = a[i]; // Dense canonical indices, checked by maintained arity.
        let v: unknown = raw;
        if (isObject(raw)) {
          const child = n.session.stateOf(raw) ?? (hasChildren ? n.childAt(i, String(i)) : undefined);
          if (child) {
            v = visitNode(child, depth + 1, store, budget, limits, withPatches);
            if (!Object.is(raw, v)) a[i] = v;
          }
        }
        addMeta(meta, store.info(v, budget), 0, limits);
        if (same && !Object.is(b[i], v)) same = false;
        if (shifted && !Object.is(b[i + offset], v)) shifted = false;
      }
    }
    // Record only verified endpoints. A duplicate prefix can make the
    // canonical splice start later; let the regular diff choose its index.
    if (shifted && (!len || !Object.is(a[0], b[0]))) {
      (n.session.verifiedShifts ??= new WeakMap()).set(out, n.base);
    }
  } else if (n.insertedKey !== undefined && !n.firstChild && !n.children?.size) {
    // The private copy contains the unchanged base plus one owned edge. A live child
    // requires traversal. Charge the same work as enumerating both lists of keys.
    meta = emptyMeta(budget);
    meta.arity = n.arity;
    const base = n.baseMeta ?? store.info(n.base, budget);
    budget.spend(base.arity + n.arity + 1);
    meta.nodes = base.nodes;
    meta.depth = base.depth;
    meta.units = base.units;
    if (base.collections) meta.collections = base.collections;
    addMeta(meta, store.info(readOwn(out, n.insertedKey), budget), n.insertedKey.length, limits);
    same = false;
  } else {
    meta = emptyMeta(budget);
    meta.arity = n.arity;
    if (n.deletedKey !== undefined && !n.firstChild && !n.children?.size && summarizeRecordRemoval(n, n.deletedKey, meta, store, budget)) {
      same = false;
    } else {
      budget.allocation?.reserve(2 + n.arity + store.info(n.base, budget).arity);
      const keys = Object.keys(out),
        baseKeys = Object.keys(n.base);
      if (keys.length > limits.maxObjectKeys) throw new CowError('LIMIT', 'Too many object keys');
      budget.spend(keys.length + baseKeys.length + 1);
      same = keys.length === baseKeys.length;
      const outRec = out as Record<string, unknown>;
      const baseRec = n.base as Record<string, unknown>;
      const hasChildren = n.firstChild !== undefined || (n.children !== undefined && n.children.size > 0);
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i]!;
        const raw = outRec[k];
        let v: unknown = raw;
        if (isObject(raw)) {
          const child = n.session.stateOf(raw) ?? (hasChildren ? n.child(k) : undefined);
          if (child) {
            v = visitNode(child, depth + 1, store, budget, limits, withPatches);
            if (!Object.is(raw, v)) outRec[k] = v;
          }
        }
        addMeta(meta, store.info(v, budget), k.length, limits);
        if (same && (k !== baseKeys[i] || !Object.is(baseRec[k], v))) same = false;
      }
    }
  }
  // Multiple changed fields can preserve the aggregate size of the record.
  // The full scan has already checked every limit. Retain the old size record
  // when all its fields still describe the new snapshot.
  const original = !same && !n.array && !n.session.allowCollections ? (n.baseMeta ?? store.info(n.base, budget)) : undefined;
  const size =
    original &&
    original.arity === meta.arity &&
    original.nodes === meta.nodes &&
    original.units === meta.units &&
    original.depth === meta.depth &&
    original.collections === meta.collections
      ? original
      : meta;
  const result = same ? n.base : store.finish(out, size, budget);
  budget.allocation?.reserve(1);
  n.published = result;
  return result;
}
