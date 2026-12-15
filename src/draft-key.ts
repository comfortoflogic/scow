import { assertArrayLength, importScalar, indexOf, isObject, safeKey } from './data.js';
import type { DraftNode } from './draft-node.js';
import { CowError } from './types.js';

declare const __SCOW_V8__: boolean;
export const v8Insert = typeof __SCOW_V8__ !== 'undefined' && __SCOW_V8__;

/** A first insertion into a clean, owned record can build the copy and define
 * the new own field together. The key is validated and the value normalized.
 * The session has no allocation counter or signal. Charge the ordinary copy
 * before creating it and clear its prototype before exposing it to draft reads.
 * Both insertion paths record a size shortcut only for a scalar or owned value:
 * an assigned draft can still change, detach or refer back to this record. */
export function insertWideField(node: DraftNode, key: string, value: unknown): void {
  const session = node.session;
  session.mark(node);
  session.budget.spend(1 + node.arity);
  node.copy = Object.setPrototypeOf({ ...node.base, [key]: value }, null);
  node.arity++;
  if (!isObject(value) || session.store.has(value)) node.insertedKey = key;
}

// Draft trap indices arrive as strings. Patch paths preserve the distinction
// between an array index and a record field containing digits.
export function validateKey(node: DraftNode, key: string): void {
  const limits = node.session.store.limits;
  if (node.collection) throw new CowError('KEY', 'Collection properties cannot be assigned or deleted');
  if (node.array) {
    const index = indexOf(key);
    if (index !== undefined) {
      assertArrayLength(index + 1, limits);
      return;
    }
  }
  safeKey(key, limits);
  if (node.array) throw new CowError('KEY', 'Array keys must be canonical indices');
}
export function patchKey(node: DraftNode, key: string | number): string {
  if (node.array ? typeof key !== 'number' : typeof key !== 'string') throw new CowError('PATCH', 'Path key does not match container type');
  if (typeof key === 'number' && (!Number.isSafeInteger(key) || key < 0 || Object.is(key, -0)))
    throw new CowError('PATCH', 'Invalid array index');
  const k = String(key);
  validateKey(node, k);
  return k;
}

/** In a canonical record a base string or number proves key presence and
 * rules out a cached child at this edge. A first scalar write needs no copy. */
export function writeFirstScalar(node: DraftNode, key: string, value: unknown): boolean {
  if (node.array || node.collection || node.copy || node.pendingKey !== undefined) return false;
  const session = node.session;
  if (session.budget.signal || session.budget.allocation || (typeof value !== 'string' && typeof value !== 'number')) return false;
  // Let normal key validation reject oversized names before a property lookup.
  if (key.length > session.store.limits.maxStringLength) return false;
  const before = (node.base as Record<string, unknown>)[key];
  if (typeof before !== typeof value) return false;
  importScalar(value, session.budget); // Same scalar checks and visit, including unchanged values.
  if (!Object.is(before, value)) {
    session.mark(node);
    node.pendingKey = key;
    node.pendingValue = value;
  }
  return true;
}
