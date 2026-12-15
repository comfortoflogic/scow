import { isObject } from './data.js';
import { end, entryValue, type CollectionKey } from './collection-store.js';
import type { MapDraft } from './map-draft.js';

/** Live iterable iterator over the immutable Map prefix followed by the
 * insertion tail. Avoids generator state-machine overhead and pair allocations. */
export function iterateMap(draft: MapDraft, kind: 'keys' | 'values' | 'entries'): IterableIterator<unknown> {
  const session = draft.node.session;
  const { order, base } = draft;
  const { ctx, state } = base;
  let cur: CollectionKey | typeof end = order.cleared ? end : state.first;
  let addedIter: IterableIterator<unknown> | undefined;
  let done = false;

  const iterator: IterableIterator<unknown> = {
    [Symbol.iterator]() {
      return this;
    },
    next(): IteratorResult<unknown> {
      if (done) return { value: undefined, done: true };
      session.check();
      while (cur !== end) {
        if (order.cleared) {
          cur = end;
          break;
        }
        const entry = ctx.getOwned(state, cur, order.budget)!;
        const k = cur;
        cur = entry.next;
        if (order.hasRemoved(k)) continue;
        if (kind === 'keys') return { value: k, done: false };
        const writes = draft.writes;
        const fromWrites = writes !== undefined && writes.size !== 0 && writes.has(k);
        const raw = fromWrites ? writes!.get(k) : entryValue(state, entry);
        const value = isObject(raw) ? draft.draftValue(k, raw, fromWrites) : raw;
        if (kind === 'entries') {
          session.budget.allocation?.reserve(3);
          return { value: [k, value], done: false };
        }
        return { value, done: false };
      }
      if (!addedIter) {
        const tail = order.promoteAdded();
        if (tail === undefined || tail.size === 0) {
          done = true;
          return { value: undefined, done: true };
        }
        addedIter = tail.values();
      }
      const step = addedIter.next();
      if (step.done) {
        done = true;
        return { value: undefined, done: true };
      }
      const k = step.value;
      if (kind === 'keys') return { value: k, done: false };
      const raw = draft.writes!.get(k);
      const value = isObject(raw) ? draft.draftValue(k, raw, true) : raw;
      if (kind === 'entries') {
        session.budget.allocation?.reserve(3);
        return { value: [k, value], done: false };
      }
      return { value, done: false };
    },
    return(): IteratorResult<unknown> {
      done = true;
      return { value: undefined, done: true };
    },
  };
  return iterator;
}
