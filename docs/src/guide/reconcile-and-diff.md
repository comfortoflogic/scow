# Reconcile & Diff

When fresh plain JSON arrives from an API or WebSocket, naive replacement breaks every object reference — forcing UI re-renders and cache invalidation. `reconcile` admits incoming data while reusing exact prior snapshot references for unchanged branches and moved array rows.

## Keyed reconciliation (`arrayKeys`)

Pass `arrayKeys` to match array elements by a scalar entity key (such as `id`) even when rows both reorder and change:

```ts
import { snapshot, reconcile, diff, applyPatches } from '@comfortoflogic/scow';

const before = snapshot({
  tasks: [
    { id: 't1', title: 'Write docs', done: false },
    { id: 't2', title: 'Ship release', done: false },
    { id: 't3', title: 'Tag version', done: false },
  ],
  owner: { name: 'Ada' },
});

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
  {
    arrayKeys: [{ path: ['tasks'], field: 'id' }],
  },
);

// Moved untouched rows and equal sibling branches keep exact identity
console.assert(after.tasks[0] === before.tasks[2]);
console.assert(after.tasks[2] === before.tasks[0]);
console.assert(after.owner === before.owner);
```

- Use `path: []` for a root array.
- If the entire refresh is equal (same values, key order, and signed zero), `reconcile` returns the exact `before` root.
- Missing keys, duplicate IDs, or non-scalar IDs safely fall back to positional matching.
- Combine with `schema` (Standard Schema v1) and `signal` (`AbortSignal`) in the same options object.

## Structural `diff`

`diff(previous, next, options?)` computes a minimal forward patch batch between any two snapshots owned by the same engine, skipping identical references in O(1):

```ts
const patches = diff(before, after);
const replayed = applyPatches(before, patches);
```
