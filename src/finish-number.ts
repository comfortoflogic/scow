import { readOwn, shallow, type Budget, type Store } from './data.js';
import { emptyRecord } from './shallow.js';
import type { DraftNode } from './draft-node.js';
import { CowError } from './types.js';
import { finishNumberFields } from './share-field.js';

declare const __SCOW_V8__: boolean;
const replaceIndex = Array.prototype.with;

/** Follow live edges to one buffered string or number replacement. A numeric
 * leaf can share the pass with a numeric root write. Verify every edge before
 * charging for traversal so the general finalizer can handle other edits. */
export function finishScalarPath(root: DraftNode, store: Store, budget: Budget): object | undefined {
  let node = root;
  let visits = 1;
  let rootField: string | undefined;
  while (!node.copy && !node.extra) {
    const key = node.pendingKey;
    const child = node.dirtyChild;
    if (key !== undefined) {
      const after = node.pendingValue;
      if (typeof after !== 'number' && typeof after !== 'string') return;
      const before = readOwn(node.base, key);
      let unitDelta = 0;
      if (typeof after === 'string') {
        if (typeof before !== 'string' || child || rootField !== undefined) return;
        unitDelta = after.length - before.length;
      } else if (typeof before !== 'number') return;
      if (!child) {
        if (Object.is(before, after)) {
          if (rootField !== undefined) return; // Only the root edit survived.
          budget.spend(visits);
          return root.base;
        }
        budget.spend(visits);
        return publish(node, key, after, rootField, store, budget, unitDelta);
      }
      if (node !== root || node.array || Object.is(before, after)) return;
      rootField = key;
    }
    if (!child || child.nextDirty || node.child(child.parentKey!) !== child) return;
    node = child;
    visits += 2; // The general commit visits the child and checks its attachment.
  }
  if (rootField === undefined) return finishBufferedPath(node, visits, store, budget);
}

/** A numeric leaf preserves its size record, so the existing path publisher
 * can reuse each ancestor's totals. Inspect the same first two changes as the
 * general traversal; it handles partially reverted prefixes on fallback. */
function finishBufferedPath(node: DraftNode, visits: number, store: Store, budget: Budget): object | undefined {
  const key = node.pendingKey;
  if (!node.extra || key === undefined || node.copy || Object.is(node.pendingValue, readOwn(node.base, key))) return;
  for (const other in node.extra) {
    if (Object.is(node.extra[other], readOwn(node.base, other))) return;
    const result = finishNumberFields(node, store, budget, visits + 1);
    if (!result || !node.parent) return result;
    return publish(node.parent, node.parentKey!, result, undefined, store, budget, 0);
  }
}

function publish(
  node: DraftNode,
  field: string,
  value: unknown,
  rootField: string | undefined,
  store: Store,
  budget: Budget,
  unitDelta: number,
): object {
  for (;;) {
    let meta = node.baseMeta ?? store.info(node.base, budget);
    if (unitDelta) {
      // Only this occurrence changes, including when a sibling aliases the base.
      // Plain sessions exclude collections. Keys, depth and node counts stay valid.
      const total = meta.units + unitDelta;
      if (total > store.limits.maxStringUnits) throw new CowError('LIMIT', 'Snapshot size/depth limit exceeded');
      meta = { nodes: meta.nodes, depth: meta.depth, units: total, arity: meta.arity };
    }
    let copy: object;
    if (node.array) {
      if (typeof __SCOW_V8__ !== 'undefined' && __SCOW_V8__) {
        // Array spread avoids V8's frozen-elements slow path; unfrozen packed arrays slice directly.
        // Only an existing index of an admitted dense array can reach this path.
        budget.spend(1 + meta.arity);
        const b = node.base as unknown[];
        const arr = Object.isFrozen(b) ? [...b] : b.slice();
        arr[Number(field)] = value;
        copy = arr;
      } else if (replaceIndex) {
        budget.spend(1 + meta.arity);
        copy = replaceIndex.call(node.base as unknown[], Number(field), value);
      } else {
        copy = shallow(node.base, budget, meta.arity);
        (copy as unknown[])[Number(field)] = value;
      }
    } else if (meta.arity === 1) {
      budget.spend(2);
      const r = emptyRecord();
      r[field] = value;
      copy = r;
    } else {
      copy = shallow(node.base, budget, meta.arity);
      (copy as Record<string, unknown>)[field] = value;
    }
    if (!node.parent && rootField !== undefined) {
      // The general two-field commit charges both key lists and all attached
      // children. Its numeric field and its completed child are distinct keys.
      budget.spend(2 * node.arity + 1 + Number(!!node.firstChild) + (node.children?.size ?? 0));
      (copy as Record<string, unknown>)[rootField] = node.pendingValue;
    }
    const result = store.finish(copy, meta, budget);
    if (!node.parent) return result;
    value = result;
    field = node.parentKey!;
    node = node.parent;
  }
}
