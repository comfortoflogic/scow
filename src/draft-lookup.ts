import type { DraftNode } from './draft-node.js';

export interface ActiveSession {
  stateOf(value: object): DraftNode | undefined;
}

/** Active draft sessions on the call stack (typically 0 outside produce, 1 inside). */
export const activeSessions: ActiveSession[] = [];

/** Check whether value is a live draft in any active session. */
export function isLiveDraft(value: object): boolean {
  return findLiveDraft(value) !== undefined;
}

/** Resolve the live DraftNode for any active draft proxy (internal only). */
export function findLiveDraft(value: object): DraftNode | undefined {
  for (let i = activeSessions.length - 1; i >= 0; i--) {
    const node = activeSessions[i]!.stateOf(value);
    if (node !== undefined) return node;
  }
  return undefined;
}

/** Resolve a live array DraftNode for a method receiver across active sessions,
 * without registering every array proxy in a global WeakMap. */
export function findArrayDraft(value: unknown): DraftNode | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  for (let i = activeSessions.length - 1; i >= 0; i--) {
    const node = activeSessions[i]!.stateOf(value);
    if (node !== undefined) return node.array ? node : undefined;
  }
  return undefined;
}

/** Check whether value is a live draft in any active session, or a revoked Proxy.
 * ECMA-262 IsArray(value) invokes zero user Proxy traps and throws TypeError iff
 * value is a revoked Proxy, avoiding a global WeakSet insertion on every DraftNode. */
export function isAnyDraft(value: object): boolean {
  if (isLiveDraft(value)) return true;
  try {
    Array.isArray(value);
    return false;
  } catch {
    return true;
  }
}
