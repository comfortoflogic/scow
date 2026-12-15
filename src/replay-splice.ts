import { MapDraft } from './map-draft.js';
import { arrayLength, assertArrayLength } from './data.js';
import { CowError } from './types.js';
import type { Session } from './session.js';
export function replaySplice(
  session: Session,
  path: readonly (string | number)[],
  index: number,
  deleteCount: number,
  items: readonly unknown[],
): void {
  const n = session.locate(path);
  if (n.collection instanceof MapDraft) throw new CowError('PATCH', 'Map membership requires mapSplice');
  if (n.collection) return n.collection.splice(index, deleteCount, items);
  if (!n.array) throw new CowError('PATCH', 'Splice requires an array');
  const len = arrayLength(n.source);
  if (index > len || deleteCount > len - index) throw new CowError('PATCH', 'Splice range outside array');
  const newLen = len - deleteCount + items.length;
  assertArrayLength(newLen, session.store.limits);
  // No spread/apply: avoid engine argument-count limits on large patch arrays.
  const delta = items.length - deleteCount;
  const move = (from: number, to: number) => {
    session.check();
    const key = String(from);
    // Retain a live draft if an earlier patch edited it. Untouched entries are already owned.
    session.write(n, String(to), n.child(key)?.proxy ?? n.value(key));
  };
  if (delta > 0) for (let i = len - 1; i >= index + deleteCount; i--) move(i, i + delta);
  if (delta < 0) for (let i = index + deleteCount; i < len; i++) move(i, i + delta);
  for (let i = 0; i < items.length; i++) {
    session.check();
    session.write(n, String(index + i), items[i]);
  }
  session.write(n, 'length', newLen);
}
