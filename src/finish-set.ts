import { noSingleAdded, type DraftMembers } from './draft-members.js';
import type { DraftNode } from './draft-node.js';
import { isObject } from './data.js';
import { publishOrdered, publishSet } from './native-set.js';
import { changedFieldMeta } from './share-field.js';
import { canUseNativeSet, cloneNativeSet, OrderedMembers, SMALL_SET_LIMIT } from './ordered-members.js';
import type { CollectionKey, CollectionState } from './collection-store.js';
import { rekeyMemberInPlace } from './set-member.js';
import { CowError, type Snapshot } from './types.js';
import type { Meta } from './data.js';

declare const __SCOW_V8__: boolean;

/** Fast V8 path for small Sets (<= 256 entries) backed by a private native Set.
 * Returns undefined on identity collision so caller falls back to full rebuild. */
function finishNativeSet(
  node: DraftNode,
  base: OrderedMembers,
  current: DraftMembers,
  meta: Meta,
  dirty: DraftNode | undefined,
  resolve: (v: unknown) => unknown,
): object | undefined {
  const { store, budget } = node.session;
  const native = base.native!;
  if (!dirty) {
    const next = cloneNativeSet(native);
    const nextMeta = { ...meta };
    let changed = false;
    let deepestRemoved = false;
    let last = base.lastMember;
    let removedLast = false;
    if (current.removed) {
      for (const key of current.removed) {
        budget.spend();
        if (!next.delete(key)) continue;
        const info = store.info(key, budget);
        nextMeta.nodes -= info.nodes;
        nextMeta.units -= info.units;
        nextMeta.collections = (nextMeta.collections ?? 0) - (info.collections ?? 0);
        if (info.depth + 1 === meta.depth) deepestRemoved = true;
        if (Object.is(key, last)) removedLast = true;
        changed = true;
      }
    }
    const addOne = (raw: unknown) => {
      budget.spend();
      const value = resolve(raw);
      if (next.has(value)) return;
      const norm = value === 0 ? 0 : value;
      next.add(norm);
      const info = store.info(norm, budget);
      nextMeta.nodes += info.nodes;
      nextMeta.units += info.units;
      nextMeta.collections = (nextMeta.collections ?? 0) + (info.collections ?? 0);
      if (info.depth + 1 > nextMeta.depth) nextMeta.depth = info.depth + 1;
      last = norm;
      removedLast = false;
      changed = true;
    };
    if (current.singleAdded !== noSingleAdded) addOne(current.singleAdded);
    else if (current.added) for (const raw of current.added) addOne(raw);
    if (!changed) return node.base;
    if (nextMeta.nodes > store.limits.maxNodes || nextMeta.units > store.limits.maxStringUnits || nextMeta.depth > store.limits.maxDepth) {
      throw new CowError('LIMIT', 'Collection size/depth limit exceeded');
    }
    nextMeta.arity = next.size;
    if (deepestRemoved && nextMeta.depth === meta.depth) {
      let depth = 1;
      for (const v of next) {
        depth = Math.max(depth, 1 + store.info(v, budget).depth);
        if (depth === meta.depth) break;
      }
      nextMeta.depth = depth;
    }
    if (!current.originalPrefix && next.size === base.size) {
      const previous = native.values();
      let same = true;
      for (const v of next) {
        if (!Object.is(v, previous.next().value)) {
          same = false;
          break;
        }
      }
      if (same) return node.base;
    }
    if (removedLast && next.size > 0) {
      for (const v of next) last = v;
    }
    return publishOrdered(OrderedMembers.fromNative(next, last, store), nextMeta, store, budget);
  }
  // Small Set with in-place object member edits: resolve dirty children once,
  // then rebuild the private Set in original insertion order in a single linear pass.
  const replacements = new Map<unknown, unknown>();
  const nextMeta = { ...meta };
  let deepestRemoved = false;
  let changed = false;
  for (let child: DraftNode | undefined = dirty; child; child = child.nextDirty) {
    budget.spend();
    if (node.child(child.parentKey!) !== child) continue;
    const before = child.base;
    if (!native.has(before) || current.hasRemoved(before)) continue;
    const after = resolve(before);
    if (Object.is(before, after)) continue;
    replacements.set(before, after);
    changed = true;
  }
  if (!changed && !current.removedSize && !current.addedSize) return node.base;
  const next = new Set<unknown>();
  let last: unknown;
  for (const v of native) {
    budget.spend();
    if (current.hasRemoved(v)) {
      const info = store.info(v, budget);
      nextMeta.nodes -= info.nodes;
      nextMeta.units -= info.units;
      nextMeta.collections = (nextMeta.collections ?? 0) - (info.collections ?? 0);
      if (info.depth + 1 === meta.depth) deepestRemoved = true;
      changed = true;
      continue;
    }
    const outV = replacements.size !== 0 && replacements.has(v) ? replacements.get(v) : v;
    if (outV !== v) {
      if (next.has(outV)) return undefined;
      const oldInfo = store.info(v, budget);
      const newInfo = store.info(outV, budget);
      if (oldInfo !== newInfo) {
        nextMeta.nodes += newInfo.nodes - oldInfo.nodes;
        nextMeta.units += newInfo.units - oldInfo.units;
        nextMeta.collections = (nextMeta.collections ?? 0) + (newInfo.collections ?? 0) - (oldInfo.collections ?? 0);
        if (newInfo.depth + 1 > nextMeta.depth) nextMeta.depth = newInfo.depth + 1;
        else if (newInfo.depth < oldInfo.depth && oldInfo.depth + 1 === meta.depth) deepestRemoved = true;
      }
    } else if (next.has(outV)) {
      return undefined;
    }
    next.add(outV);
    last = outV;
  }
  const addTail = (raw: unknown) => {
    budget.spend();
    const value = resolve(raw);
    if (next.has(value)) return;
    const norm = value === 0 ? 0 : value;
    next.add(norm);
    const info = store.info(norm, budget);
    nextMeta.nodes += info.nodes;
    nextMeta.units += info.units;
    nextMeta.collections = (nextMeta.collections ?? 0) + (info.collections ?? 0);
    if (info.depth + 1 > nextMeta.depth) nextMeta.depth = info.depth + 1;
    last = norm;
    changed = true;
  };
  if (current.singleAdded !== noSingleAdded) addTail(current.singleAdded);
  else if (current.added) for (const raw of current.added) addTail(raw);
  if (!changed) return node.base;
  if (nextMeta.nodes > store.limits.maxNodes || nextMeta.units > store.limits.maxStringUnits || nextMeta.depth > store.limits.maxDepth) {
    throw new CowError('LIMIT', 'Collection size/depth limit exceeded');
  }
  nextMeta.arity = next.size;
  if (deepestRemoved && nextMeta.depth === meta.depth) {
    let depth = 1;
    for (const v of next) {
      depth = Math.max(depth, 1 + store.info(v, budget).depth);
      if (depth === meta.depth) break;
    }
    nextMeta.depth = depth;
  }
  if (!current.originalPrefix && next.size === base.size) {
    const previous = native.values();
    let same = true;
    for (const v of next) {
      if (!Object.is(v, previous.next().value)) {
        same = false;
        break;
      }
    }
    if (same) return node.base;
  }
  return publishOrdered(OrderedMembers.fromNative(next, last, store), nextMeta, store, budget);
}

/** Preserve trie paths for large Sets and clone private native Sets for small
 * V8 Sets (<= 256 entries). Clears and identity collisions fall back cleanly. */
export function finishSet(node: DraftNode, current: DraftMembers, resolve: (v: unknown) => unknown, withPatches: boolean) {
  const { store, budget } = node.session;
  const base = current.base,
    meta = store.info(node.base, budget);
  if (current.originalPrefix && !node.dirtyChild && current.addedSize === 1) {
    const raw = current.singleAdded !== noSingleAdded ? current.singleAdded : current.added!.values().next().value;
    const value = resolve(raw);
    // When value === raw, SetDraft.add already proved absence from base under originalPrefix.
    if (value === raw || !base.has(value, budget)) {
      const valInfo = store.info(value, budget);
      const nodes = meta.nodes + valInfo.nodes;
      const units = meta.units + valInfo.units;
      const depth = valInfo.depth + 1 > meta.depth ? valInfo.depth + 1 : meta.depth;
      const limits = store.limits;
      if (nodes > limits.maxNodes || units > limits.maxStringUnits || depth > limits.maxDepth) {
        throw new CowError('LIMIT', 'Snapshot size/depth limit exceeded');
      }
      const collections = (meta.collections ?? 0) + (valInfo.collections ?? 0);
      const nextMeta = collections
        ? { nodes, depth, units, arity: meta.arity + 1, collections }
        : { nodes, depth, units, arity: meta.arity + 1 };
      let nextOrdered: OrderedMembers;
      if (
        typeof __SCOW_V8__ !== 'undefined' &&
        __SCOW_V8__ &&
        base.native !== undefined &&
        base.native.size < SMALL_SET_LIMIT &&
        canUseNativeSet(budget)
      ) {
        budget.spend(base.native.size + 1);
        const copy = cloneNativeSet(base.native);
        const norm = value === 0 ? 0 : value;
        copy.add(norm);
        nextOrdered = OrderedMembers.fromNative(copy, norm, store);
      } else {
        budget.allocation?.reserve(6);
        nextOrdered = base.append(value, budget, !budget.allocation);
      }
      const result = publishOrdered(nextOrdered, nextMeta, store, budget);
      if (withPatches) (node.session.setAppends ??= new WeakMap()).set(result, node.base);
      return result;
    }
  }
  const dirty = node.dirtyChild;
  if (current.originalPrefix && !current.addedSize && dirty && !dirty.nextDirty && node.child(dirty.parentKey!) === dirty) {
    const next = resolve(dirty.base);
    if (next === dirty.base) return node.base;
    const updated = changedFieldMeta(meta, dirty.base, next, store, budget);
    if (updated && isObject(next)) return publishOrdered(base.replace(dirty.base, next, budget), updated, store, budget);
  }
  if (
    typeof __SCOW_V8__ !== 'undefined' &&
    __SCOW_V8__ &&
    base.native !== undefined &&
    !current.cleared &&
    canUseNativeSet(budget) &&
    current.size <= SMALL_SET_LIMIT
  ) {
    const fast = finishNativeSet(node, base, current, meta, dirty, resolve);
    if (fast !== undefined) return fast;
  }
  // Incremental CHAMP update for non-cleared Sets: preserves untouched trie paths
  // across deletes, multiple member edits, and appends.
  if (!current.cleared && base.size > 0) {
    let ctx;
    let baseState: CollectionState;
    if (typeof __SCOW_V8__ !== 'undefined' && __SCOW_V8__ && base.ctx === undefined) {
      ({ ctx, state: baseState } = base.ensureTrie(budget));
    } else {
      ctx = base.ctx!;
      baseState = base.state!;
    }
    budget.allocation?.reserve(14);
    const owner = {};
    const state: CollectionState = { ...baseState };
    const nextMeta = { ...meta };
    let changed = false;
    let deepestRemoved = false;
    let collision = false;
    const account = (v: unknown, sign: number) => {
      const info = store.info(v, budget);
      nextMeta.collections = (nextMeta.collections ?? 0) + sign * (info.collections ?? 0);
      if (sign > 0) nextMeta.depth = Math.max(nextMeta.depth, info.depth + 1);
      else if (info.depth + 1 === meta.depth) deepestRemoved = true;
    };
    if (current.removed) {
      for (const key of current.removed) {
        budget.spend();
        account(key, -1);
        ctx.update(state, key as CollectionKey, undefined, true, owner, budget, false);
        changed = true;
      }
    }
    for (let child = node.dirtyChild; child; child = child.nextDirty) {
      budget.spend();
      if (node.child(child.parentKey!) !== child) continue;
      const before = child.base;
      const entry = ctx.getOwned(state, before as CollectionKey, budget);
      if (!entry) continue;
      const after = resolve(before);
      if (Object.is(before, after)) continue;
      if (!isObject(after) || ctx.get(state, after as CollectionKey, budget)) {
        collision = true;
        break;
      }
      account(before, -1);
      account(after, 1);
      rekeyMemberInPlace(ctx, state, before as Snapshot<object>, after as Snapshot<object>, entry, owner, budget, false);
      changed = true;
    }
    if (!collision) {
      const added = current.promoteAdded();
      if (added) {
        for (const raw of added) {
          budget.spend();
          const value = resolve(raw);
          if (ctx.get(state, value as CollectionKey, budget)) continue;
          account(value, 1);
          ctx.update(state, value as CollectionKey, true, false, owner, budget, false);
          changed = true;
        }
      }
      if (!changed) return node.base;
      if (state.nodes > store.limits.maxNodes || state.units > store.limits.maxStringUnits) {
        throw new CowError('LIMIT', 'Collection size/depth limit exceeded');
      }
      nextMeta.nodes = state.nodes;
      nextMeta.units = state.units;
      nextMeta.arity = state.size;
      const result = new OrderedMembers(ctx, state);
      if (deepestRemoved && nextMeta.depth === meta.depth) {
        let depth = 1;
        for (const v of result.values(budget)) {
          depth = Math.max(depth, 1 + store.info(v, budget).depth);
          if (depth === meta.depth) break;
        }
        nextMeta.depth = depth;
      }
      if (!current.originalPrefix && state.size === base.size) {
        const previous = base.values(budget);
        let same = true;
        for (const v of result.values(budget)) {
          if (!Object.is(v, previous.next().value)) {
            same = false;
            break;
          }
        }
        if (same) return node.base;
      }
      return publishOrdered(result, nextMeta, store, budget);
    }
  }
  const original = base.values(budget);
  let same = current.size === base.size;
  budget.allocation?.reserve(1 + current.size);
  const out = new Set();
  for (const raw of current) {
    budget.spend();
    const value = resolve(raw);
    out.add(value);
    if (same && !Object.is(value, original.next().value)) same = false;
  }
  return same ? node.base : publishSet(out, store, budget);
}
