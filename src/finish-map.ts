import { emptyMeta } from './data.js';
import { noSingleAdded } from './draft-members.js';
import { OrderedMap } from './native-map.js';
import type { DraftNode } from './draft-node.js';
import type { MapDraft } from './map-draft.js';
import { end, type CollectionKey, type CollectionState } from './collection-store.js';
import { CowError } from './types.js';

/** Delete detached entries, update surviving values in place, then append the
 * insertion tail. One private owner lets the whole batch share copied paths.
 * Size limits apply to the finished graph so swapping two large values works
 * regardless of which key the recipe visited first. */
export function finishMap(d: MapDraft, resolve: (key: unknown, knownBase: unknown) => unknown, resolveNode?: (child: DraftNode) => object) {
  const { store, budget } = d.node.session,
    base = d.base;
  const original = store.info(d.node.base, budget);
  budget.allocation?.reserve(14);
  const owner = {},
    meta = d.order.cleared ? emptyMeta(budget) : { ...original };
  if (d.order.cleared) meta.collections = 1;
  const state: CollectionState = d.order.cleared ? { first: end, last: end, size: 0, nodes: 1, units: 0 } : { ...base.state };
  let changed = d.order.cleared && !!base.size;
  let deepestRemoved = false;
  const account = (v: unknown, sign: number) => {
    const info = store.info(v, budget);
    meta.collections = (meta.collections ?? 0) + sign * (info.collections ?? 0);
    if (sign > 0) meta.depth = Math.max(meta.depth, info.depth + 1);
    else if (info.depth + 1 === original.depth) deepestRemoved = true;
  };
  if (d.order.removed) {
    for (const key of d.order.removed) {
      budget.spend();
      account(key, -1);
      account(base.value(key, budget), -1);
      base.ctx.update(state, key as CollectionKey, undefined, true, owner, budget, false);
      changed = true;
    }
  }
  // When only existing object values were edited in place (no map.set/delete/clear),
  // iterate tokens directly using child.base as the prior value, avoiding Set allocation,
  // redundant CHAMP lookups, and re-importing already-owned resolved values.
  const alreadyOwned = !budget.allocation;
  const writesSize = d.writes?.size ?? 0;
  const addedSize = d.order.addedSize;
  if (writesSize === 0 && d.order.originalPrefix && addedSize === 0 && alreadyOwned && resolveNode && d.tokens) {
    let dirtyCount = 0;
    for (let c = d.node.dirtyChild; c; c = c.nextDirty) {
      if ((c.parentIndex >= 0 ? d.node.childAt(c.parentIndex, c.parentKey!) : d.node.child(c.parentKey!)) === c) dirtyCount++;
    }
    if (dirtyCount === 0) return d.node.base;
    const pageReplacements = dirtyCount >= Math.max(32, Math.ceil(base.size / 16));
    for (const [key, token] of d.tokens) {
      d.node.session.check();
      const child = d.node.child(token);
      if (!child || !child.dirty) continue;
      const before = child.base;
      const after = resolveNode(child);
      if (Object.is(before, after)) continue;
      const oldInfo = store.info(before, budget);
      const nextInfo = store.info(after, budget);
      if (oldInfo !== nextInfo) {
        meta.collections = (meta.collections ?? 0) + (nextInfo.collections ?? 0) - (oldInfo.collections ?? 0);
        if (nextInfo.depth + 1 > meta.depth) meta.depth = nextInfo.depth + 1;
        else if (nextInfo.depth < oldInfo.depth && oldInfo.depth + 1 === original.depth) deepestRemoved = true;
      }
      base.ctx.update(state, key as CollectionKey, after, false, owner, budget, false, pageReplacements, true, oldInfo, nextInfo);
      changed = true;
    }
  } else {
    // When only brand-new keys were appended and no existing value was drafted,
    // skip allocating the changes Set and checking existing entries.
    const appendOnly = writesSize === addedSize && (d.tokens?.size ?? 0) === 0;
    if (!appendOnly) {
      const keys = d.changes();
      // Move only actually changed values into pages during a dense value-only
      // batch. Inserts and isolated replacements on a fresh Map stay inline.
      const pageReplacements = d.order.originalPrefix && !addedSize && keys.size >= Math.max(32, Math.ceil(base.size / 16));
      for (const key of keys) {
        if (addedSize !== 0 && d.order.hasAdded(key)) continue;
        const before = base.value(key, budget),
          after = resolve(key, before);
        if (Object.is(before, after)) continue;
        const oldInfo = store.info(before, budget);
        const nextInfo = store.info(after, budget);
        if (oldInfo !== nextInfo) {
          meta.collections = (meta.collections ?? 0) + (nextInfo.collections ?? 0) - (oldInfo.collections ?? 0);
          if (nextInfo.depth + 1 > meta.depth) meta.depth = nextInfo.depth + 1;
          else if (nextInfo.depth < oldInfo.depth && oldInfo.depth + 1 === original.depth) deepestRemoved = true;
        }
        base.ctx.update(state, key as CollectionKey, after, false, owner, budget, false, pageReplacements, alreadyOwned, oldInfo, nextInfo);
        changed = true;
      }
    }
  }
  if (d.order.singleAdded !== noSingleAdded) {
    const key = d.order.singleAdded;
    budget.spend();
    const value = resolve(key, undefined);
    account(key, 1);
    const valInfo = store.info(value, budget);
    meta.collections = (meta.collections ?? 0) + (valInfo.collections ?? 0);
    if (valInfo.depth + 1 > meta.depth) meta.depth = valInfo.depth + 1;
    base.ctx.update(state, key as CollectionKey, value, false, owner, budget, false, false, alreadyOwned, undefined, valInfo, alreadyOwned);
    changed = true;
  } else if (d.order.added !== undefined) {
    for (const key of d.order.added) {
      budget.spend();
      const value = resolve(key, undefined);
      account(key, 1);
      const valInfo = store.info(value, budget);
      meta.collections = (meta.collections ?? 0) + (valInfo.collections ?? 0);
      if (valInfo.depth + 1 > meta.depth) meta.depth = valInfo.depth + 1;
      base.ctx.update(state, key as CollectionKey, value, false, owner, budget, false, false, alreadyOwned, undefined, valInfo);
      changed = true;
    }
  }
  if (!changed) return d.node.base;
  if (state.nodes > store.limits.maxNodes || state.units > store.limits.maxStringUnits) throw new CowError('LIMIT', 'Map size exceeded');
  meta.nodes = state.nodes;
  meta.units = state.units;
  meta.arity = state.size;
  const result = new OrderedMap(base.ctx, state);
  // A deleted deepest edge may have a surviving sibling of the same height.
  // Stop at the first witness. Only a genuine height decrease needs a full scan.
  if (deepestRemoved && meta.depth === original.depth) {
    let depth = 1;
    for (const [k, v] of result.entries(budget)) {
      depth = Math.max(depth, 1 + store.info(k, budget).depth, 1 + store.info(v, budget).depth);
      if (depth === original.depth) break;
    }
    meta.depth = depth;
  }
  // A delete/reinsert or clear/repopulate can reproduce exactly the old order.
  if (!d.order.originalPrefix && state.size === base.size) {
    const previous = base.entries(budget);
    let same = true;
    for (const [k, v] of result.entries(budget)) {
      const entry = previous.next().value!;
      if (!Object.is(entry[0], k) || !Object.is(entry[1], v)) {
        same = false;
        break;
      }
    }
    if (same) return d.node.base;
  }
  return result.publish(meta, budget);
}
