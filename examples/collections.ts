// Run with: bun examples/collections.ts (or: node examples/collections.ts)
//
// Demonstrates both collection models:
// 1. Native Map and Set recipes admitted via create() (with patch generation & undo)
// 2. Standalone persistent collections (ImmutableMap, ImmutableSet, PersistentVector)

import assert from 'node:assert/strict';
import { applyPatches, create, createCow, createPersistentVector, produceWithPatches } from '@comfortoflogic/scow';

// ---------------------------------------------------------------------------
// 1. Native Map & Set inside produce recipes
// ---------------------------------------------------------------------------
// Plain snapshot() rejects native Map/Set so mutable internal slots never leak.
// Use create() to copy native Maps and Sets into read-only views backed by private
// ordered storage. Inside the initial create() callback, you can still look up
// entries by the caller's raw input object (`team`).
const team = { id: 'core' };
const base = create(
  {
    members: new Set([{ id: 1, name: 'Ada' }]),
    scores: new Map([[team, { points: 10 }]]),
  },
  (draft) => {
    draft.scores.get(team)!.points += 5;
  },
);

// On subsequent produce() / produceWithPatches() calls, address object keys using
// the detached owned key from the published snapshot (`teamKey`).
const [teamKey] = base.scores.keys();
const change = produceWithPatches(base, (draft) => {
  // Editing a Set object member updates it in place without changing insertion order.
  for (const member of draft.members) member.name = 'Ada Lovelace';
  draft.members.add({ id: 2, name: 'Grace' });
  draft.scores.get(teamKey!)!.points += 10;
});

// Previous snapshot is untouched; new version reflects all edits.
assert.equal(base.members.size, 1);
assert.equal(change.state.members.size, 2);
assert.equal(change.state.scores.get(teamKey!)!.points, 25);

// Forward and inverse patches work across native Maps and Sets, preserving order.
const undone = applyPatches(change.state, change.inversePatches);
assert.equal(undone.members.size, 1);
assert.equal(undone.scores.get(teamKey!)!.points, 15);

// ---------------------------------------------------------------------------
// 2. Standalone persistent collections (versioned Map, Set, and Vector)
// ---------------------------------------------------------------------------
// Useful when you want explicit immutable collection APIs with structural sharing
// across versions. Object keys and Set members must be snapshots from the same engine.
const cow = createCow();
const key = cow.snapshot({ id: 'k1' });

const map = cow.createImmutableMap().set(key, 'active');
const set = cow.createImmutableSet().add(key);

// updateMember() edits an owned Set member in place at its original insertion position
// and returns a new Set version without altering earlier versions.
const editedSet = set.updateMember(key, (item) => {
  item.id = 'k2';
});

assert.equal(map.get(key), 'active');
assert.equal(set.has(key), true);
assert.equal(editedSet.has(key), false);
assert.equal(editedSet.size, 1);

// PersistentVector shares interior tree nodes across slice(), concat(), and splice().
const vec = createPersistentVector([1, 2, 3, 4]);
const rotated = vec.slice(2, 4).concat(vec.slice(0, 2));
assert.deepEqual(vec.toArray(), [1, 2, 3, 4]);
assert.deepEqual(rotated.toArray(), [3, 4, 1, 2]);

console.log('collections: native Map/Set patches OK | vector rotated:', JSON.stringify(rotated.toArray()));
