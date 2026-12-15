// Run with: bun examples/basics.ts (or: node examples/basics.ts)
//
// Demonstrates core copy-on-write state updates:
// - admitting plain JS data into an owned snapshot
// - mutating a draft synchronously with structural sharing on untouched branches
// - no-op identity preservation
// - default vs opt-in runtime freezing (autoFreeze)

import assert from 'node:assert/strict';
import { createCow, produce, snapshot } from '@comfortoflogic/scow';

interface AppState {
  user: { name: string; role: string };
  cart: { sku: string; qty: number }[];
  settings: { theme: 'light' | 'dark' };
}

// 1. Admit plain application data once.
// snapshot() validates and clones the input into engine-owned storage so later
// mutations to external objects can never corrupt the snapshot.
const initial = snapshot<AppState>({
  user: { name: 'Ada', role: 'admin' },
  cart: [
    { sku: 'book', qty: 1 },
    { sku: 'pen', qty: 2 },
  ],
  settings: { theme: 'dark' },
});

// 2. Update state by mutating the draft inside a synchronous recipe.
// Recipes must return undefined; the draft proxy is automatically revoked on exit.
const updated = produce(initial, (draft) => {
  draft.user.name = 'Grace';
  draft.cart[0]!.qty += 1;
});

// The original snapshot is completely unchanged.
assert.equal(initial.user.name, 'Ada');
assert.equal(initial.cart[0]!.qty, 1);
assert.equal(updated.user.name, 'Grace');
assert.equal(updated.cart[0]!.qty, 2);

// 3. Structural sharing: only edited containers and their ancestors are copied.
// Untouched branches keep exact reference identity (useful for memoized selectors).
assert.equal(updated.settings, initial.settings);
assert.equal(updated.cart[1], initial.cart[1]);

// 4. No-op identity: writing the same value (or reverting a write) returns the
// exact same root snapshot without allocating a new version.
const same = produce(updated, (draft) => {
  draft.user.name = 'Grace';
});
assert.equal(same, updated);

// 5. Runtime freezing is opt-in (autoFreeze defaults to false for speed).
// Compile-time Snapshot<T> types, private ownership, and copy-on-write isolation
// always apply; enable autoFreeze when you also want runtime Object.freeze().
assert.equal(Object.isFrozen(updated), false);

// Opt in for every snapshot produced by an isolated engine:
const frozenEngine = createCow({ autoFreeze: true });
const frozen = frozenEngine.snapshot({ count: 1 });
assert.equal(Object.isFrozen(frozen), true);

// Or opt in for a single call on the default engine:
const frozenPerCall = produce(
  updated,
  (draft) => {
    draft.user.role = 'owner';
  },
  { autoFreeze: true },
);
assert.equal(Object.isFrozen(frozenPerCall), true);
assert.equal(Object.isFrozen(frozenPerCall.user), true);

console.log('basics:', updated.user.name, '| shared settings:', updated.settings === initial.settings);
