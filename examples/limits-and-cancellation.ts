// Run with: bun examples/limits-and-cancellation.ts (or: node examples/limits-and-cancellation.ts)
//
// Demonstrates bounded execution and cooperative cancellation:
// - configuring per-engine structural and cumulative allocation limits with createCow()
// - aborting a transaction cleanly via AbortController ({ signal })
// - verifying atomic rollback and automatic revocation of leaked drafts

import assert from 'node:assert/strict';
import { CowError, createCow } from '@comfortoflogic/scow';

// 1. Configure an isolated engine with strict resource bounds.
// - maxDepth: maximum container nesting depth
// - maxArrayLength: maximum array length allowed during admission or edits
// - maxAllocationSlots: optional cumulative cap on engine allocations per call
//   (discarding or reverting a copy does not refund spent slots)
const bounded = createCow({
  maxDepth: 3,
  maxArrayLength: 5,
  maxAllocationSlots: 200,
});

const state = bounded.snapshot({ items: [1, 2, 3] });

// Pushing 3 items would exceed maxArrayLength (5), throwing CowError('LIMIT')
// and leaving the original snapshot completely intact.
assert.throws(
  () =>
    bounded.produce(state, (draft) => {
      draft.items.push(4, 5, 6);
    }),
  (err: unknown) => err instanceof CowError && err.code === 'LIMIT',
);
assert.deepEqual(state.items, [1, 2, 3]);

// 2. Cooperative cancellation with AbortController (or any `{ aborted: boolean }` object).
// Passing `{ signal }` stops the operation if already aborted or when aborted mid-recipe,
// throws CowError('CANCELLED'), discards all writes, and revokes every created draft proxy.
const controller = new AbortController();
let leakedDraft: { items: number[] } | undefined;

assert.throws(
  () =>
    bounded.produce(
      state,
      (draft) => {
        leakedDraft = draft;
        draft.items[0] = 99;
        controller.abort();
      },
      { signal: controller.signal },
    ),
  (err: unknown) => err instanceof CowError && err.code === 'CANCELLED',
);

// Original state is unchanged and the captured draft is permanently revoked.
assert.deepEqual(state.items, [1, 2, 3]);
assert.throws(() => leakedDraft!.items[0], TypeError);

console.log('limits-and-cancellation: LIMIT enforced, CANCELLED rolled back and revoked draft');
