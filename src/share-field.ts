import { CowError } from './types.js';
import { isObject, readOwn, shallow, type Meta } from './data.js';
import { emptyRecord } from './shallow.js';
import type { Budget, Store } from './data.js';
import type { DraftNode } from './draft-node.js';

declare const __SCOW_V8__: boolean;

/** Replace one existing edge of an admitted container. Subtree sizes and
 * string units count occurrences, so subtracting one old edge is exact even
 * with aliases. Shrinking a deepest child can expose another deepest sibling;
 * only that case needs the general scan to determine the new height. */
export function changedFieldMeta(
  base: Meta,
  before: unknown,
  after: unknown,
  store: Store,
  budget: Budget,
  reuse = false,
): Meta | undefined {
  const old = isObject(before) ? store.info(before, budget) : undefined;
  const next = isObject(after) ? store.info(after, budget) : undefined;
  // An equal immutable size record proves equality of all subtree counts.
  // Finite numbers also contribute identical counts regardless of their value.
  if (reuse && (old ? old === next : typeof before === 'number' && typeof after === 'number')) return base;
  const oldDepth = old?.depth ?? 0,
    nextDepth = next?.depth ?? 0;
  if (nextDepth < oldDepth && oldDepth + 1 === base.depth && base.arity > 1) return undefined;
  const depth = base.arity === 1 ? nextDepth + 1 : Math.max(base.depth, nextDepth + 1);
  const nodes = base.nodes - (old?.nodes ?? 1) + (next?.nodes ?? 1);
  const units =
    base.units -
    (old?.units ?? (typeof before === 'string' ? before.length : 0)) +
    (next?.units ?? (typeof after === 'string' ? after.length : 0));
  const limits = store.limits;
  if (nodes > limits.maxNodes || units > limits.maxStringUnits || depth > limits.maxDepth) {
    throw new CowError('LIMIT', 'Snapshot size/depth limit exceeded');
  }
  const meta: Meta = { nodes, units, depth, arity: base.arity };
  const collections = (base.collections ?? 0) - (old?.collections ?? 0) + (next?.collections ?? 0);
  if (collections) meta.collections = collections;
  return meta;
}
export function finishField(
  node: DraftNode,
  key: string,
  before: unknown,
  after: unknown,
  store: Store,
  budget: Budget,
): object | undefined {
  if (Object.is(before, after)) return node.base;
  const baseMeta = node.baseMeta ?? store.info(node.base, budget);
  const meta = changedFieldMeta(baseMeta, before, after, store, budget, !node.session.allowCollections);
  if (!meta) return undefined;
  let out: object;
  if (!node.array && baseMeta.arity === 1) {
    budget.allocation?.reserve(2);
    budget.spend(2);
    const r = emptyRecord();
    r[key] = after;
    out = r;
  } else {
    // Only this existing slot changed; any other buffered keys already reverted to base.
    out = shallow(node.base, budget, baseMeta.arity);
    if (node.array) (out as unknown[])[Number(key)] = after;
    else (out as Record<string, unknown>)[key] = after;
  }
  return store.finish(out, meta, budget);
}

/** Called only after discovering two effective changes in a still-unmaterialized
 * node. One buffered numeric replacement and one resolved child with identical
 * size metadata preserve the entire record's totals. All other fields come
 * directly from the owned base, which cannot contain draft proxies. */
export function finishNumberAndChild(node: DraftNode, store: Store, budget: Budget): object | undefined {
  const child = node.dirtyChild;
  if (
    node.array ||
    node.extra ||
    !child?.published ||
    child.nextDirty ||
    node.pendingKey === undefined ||
    typeof node.pendingValue !== 'number' ||
    typeof readOwn(node.base, node.pendingKey) !== 'number' ||
    store.info(child.base, budget) !== store.info(child.published, budget)
  )
    return;
  const copy = node.materialize();
  // The general scan charges both key lists, one fixed unit and one visit
  // for every attached child (including another visit to the published child).
  budget.spend(2 * node.arity + 1 + Number(!!node.firstChild) + (node.children?.size ?? 0));
  (copy as Record<string, unknown>)[child.parentKey!] = child.published;
  return store.finish(copy, store.info(node.base, budget), budget);
}

/** Called after two effective changes are known. With no attached children the
 * overlay contains every edit. Replacing only existing numbers preserves all
 * subtree counts, even when untouched fields contain shared objects. */
export function finishNumberFields(node: DraftNode, store: Store, budget: Budget, pathVisits = 0): object | undefined {
  if (node.array || node.firstChild || node.children?.size) return;
  const base = node.base as Record<string, unknown>;
  if (typeof node.pendingValue !== 'number' || typeof base[node.pendingKey!] !== 'number') return;
  for (const key in node.extra) {
    if (typeof node.extra[key] !== 'number' || typeof base[key] !== 'number') return;
  }
  if (pathVisits) budget.spend(pathVisits); // Charge the verified edges and first overflow comparison.
  const out = node.materialize();
  // Preserve the work charged by the two equally sized key lists at commit.
  budget.spend(2 * node.arity + 1);
  return store.finish(out, node.baseMeta ?? store.info(base, budget), budget);
}
