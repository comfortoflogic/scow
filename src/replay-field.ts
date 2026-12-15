import { MapDraft } from './map-draft.js';
import type { Session } from './session.js';
import { patchKey } from './draft-key.js';
import { own } from './data.js';
import { CowError } from './types.js';
// Field edits resolve against the private state produced by earlier patches.
export function setPath(session: Session, path: readonly (string | number)[], value: unknown): void {
  if (path.length === 0) throw new CowError('PATCH', 'Use replaceRoot to replace a root');
  const n = session.locate(path, path.length - 1);
  if (n.collection instanceof MapDraft) return n.collection.replaceAt(path[path.length - 1]!, value);
  const k = patchKey(n, path[path.length - 1]!);
  if (n.array && !own(n.source, k)) throw new CowError('PATCH', 'Use splice to insert array elements');
  session.check();
  session.write(n, k, value);
}
export function removePath(session: Session, path: readonly (string | number)[]): void {
  if (path.length === 0) throw new CowError('PATCH', 'Root removal is unsupported');
  const n = session.locate(path, path.length - 1);
  const k = patchKey(n, path[path.length - 1]!);
  if (n.array || !own(n.source, k)) throw new CowError('PATCH', 'Remove requires an existing record property');
  session.check();
  session.delete(n, k);
}
