// Run with: bun examples/reconcile-and-diff.ts (or: node examples/reconcile-and-diff.ts)
//
// Demonstrates refreshing state from an external source (e.g. a server fetch)
// with reconcile() + keyed array matching (`arrayKeys`), and computing minimal
// forward patches between two snapshots with diff().

import assert from 'node:assert/strict';
import { applyPatches, diff, reconcile, snapshot } from '@comfortoflogic/scow';

interface TaskBoard {
  tasks: { id: string; title: string; done: boolean }[];
  owner: { name: string };
}

const before = snapshot<TaskBoard>({
  tasks: [
    { id: 't1', title: 'Write docs', done: false },
    { id: 't2', title: 'Ship release', done: false },
    { id: 't3', title: 'Tag version', done: false },
  ],
  owner: { name: 'Ada' },
});

// Incoming plain JSON from a server:
// - `t1` and `t3` moved positions without changing contents
// - `t2` stayed at index 1 and changed both `title` and `done`
// - `owner` is deeply equal to `before.owner`
//
// Declaring `arrayKeys` tells reconcile() to match rows by their scalar `id` field
// rather than purely by array index, preserving references even when rows move and edit.
const after = reconcile(
  before,
  {
    tasks: [
      { id: 't3', title: 'Tag version', done: false },
      { id: 't2', title: 'Ship 0.1.0', done: true },
      { id: 't1', title: 'Write docs', done: false },
    ],
    owner: { name: 'Ada' },
  },
  { arrayKeys: [{ path: ['tasks'], field: 'id' }] },
);

// Moved untouched rows and unchanged sibling branches reuse exact prior references.
assert.equal(after.tasks[0], before.tasks[2]);
assert.equal(after.tasks[2], before.tasks[0]);
assert.equal(after.owner, before.owner);
assert.equal(after.tasks[1]!.done, true);

// diff() derives a forward patch batch between any two snapshots owned by the same
// engine, pruning identical branches by reference equality.
const patches = diff(before, after);
assert.deepEqual(applyPatches(before, patches), after);

console.log('reconcile-and-diff:', patches.length, 'patches | reused moved rows:', after.tasks[0] === before.tasks[2]);
