// Run with: bun examples/patches-and-undo.ts (or: node examples/patches-and-undo.ts)
//
// Demonstrates typed patch generation, forward replication, undo/redo via
// inversePatches, and atomic whole-state resets with replaceRoot.

import assert from 'node:assert/strict';
import { applyPatches, produceWithPatches, replaceRoot, snapshot } from '@comfortoflogic/scow';

interface DocState {
  title: string;
  tags: string[];
  published: boolean;
}

const initial = snapshot<DocState>({
  title: 'Draft',
  tags: ['ts'],
  published: false,
});

// 1. Capture net changes as typed forward and inverse patch batches.
// Paths use string keys for records and integer indices for arrays (no string
// pointer parsing or key coercion).
const edit = produceWithPatches(initial, (draft) => {
  draft.title = 'Release notes';
  draft.tags.push('immutable');
  draft.published = true;
});

// 2. Forward replay: apply the patches to a matching base snapshot (for example,
// syncing a replica or applying an audited mutation batch).
const synced = applyPatches(initial, edit.patches);
assert.deepEqual(synced, edit.state);

// 3. Undo: apply inversePatches to the updated state to restore the exact prior state.
const undone = applyPatches(synced, edit.inversePatches);
assert.deepEqual(undone, initial);

// 4. Whole-state replacement: replaceRoot swaps the entire root (e.g. logout or
// workspace reset) and emits a single reversible replaceRoot patch in each direction.
const reset = replaceRoot(edit.state, { title: 'Untitled', tags: [], published: false });
assert.equal(reset.state.title, 'Untitled');
assert.deepEqual(applyPatches(reset.state, reset.inversePatches), edit.state);

console.log('patches-and-undo:', edit.patches.length, 'forward patches | undo restored:', undone.title);
