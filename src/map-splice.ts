import type { MapDraft } from './map-draft.js';
import { CowError } from './types.js';
import { assertArrayLength } from './data.js';
/** The flat items payload alternates key/value. Rebuild insertion order in
 * private storage after checking all ranges and collisions. Carry live edits
 * in surviving values through preceding operations in the same batch. */
export function spliceMap(draft: MapDraft, index: number, count: number, items: readonly unknown[]) {
  if (index > draft.order.size || count > draft.order.size - index || items.length % 2) throw new CowError('PATCH', 'Invalid Map splice');
  const size = draft.order.size - count + items.length / 2;
  assertArrayLength(size, draft.node.session.store.limits);
  draft.node.session.budget.allocation?.reserve(1 + 2 * size);
  const next = new Map();
  const insert = () => {
    for (let i = 0; i < items.length; i += 2) {
      draft.node.session.check();
      next.set(items[i], items[i + 1]);
    }
  };
  let at = 0;
  for (const k of draft.order) {
    draft.node.session.check();
    if (at === index) insert();
    if (at < index || at >= index + count) next.set(k, draft.node.child(draft.token(k))?.proxy ?? draft.raw(k));
    at++;
  }
  if (index === at) insert();
  if (next.size !== size) throw new CowError('PATCH', 'Duplicate Map key');
  draft.reset(next);
}
