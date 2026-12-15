// Run with: bun examples/immer-compat.ts (or: node examples/immer-compat.ts)
//
// Demonstrates the optional `@comfortoflogic/scow/immer` compatibility layer:
// - 1-line import swap from `immer` (direct & curried `produce`, `nothing`, `current`)
// - `autoFreeze: true` by default (matching Immer; toggle via `setAutoFreeze(false)` or `new Immer`)
// - Immer `{ op: 'add' | 'replace' | 'remove', path, value }` patches upgraded with
//   scow's optional `authorize` policy and Standard Schema v1 validation
// - zero-copy interoperability with core `@comfortoflogic/scow` (shared ownership store)

import assert from 'node:assert/strict';
import { isSnapshot } from '@comfortoflogic/scow';
import {
  applyPatches,
  CowError,
  current,
  enableMapSet,
  enablePatches,
  Immer,
  nothing,
  produce,
  produceWithPatches,
} from '@comfortoflogic/scow/immer';
import type { Draft, StandardSchemaV1 } from '@comfortoflogic/scow';

// Existing Immer setup calls work as harmless no-ops (Map/Set & patches are always on).
enableMapSet();
enablePatches();

interface TodoState {
  todos: { id: number; text: string; done: boolean }[];
  filter: 'all' | 'active' | 'done';
}

const initial: TodoState = {
  todos: [{ id: 1, text: 'Try scow', done: false }],
  filter: 'all',
};

// 1. Direct produce(): auto-admits plain objects on first call and freezes by default
// (matching Immer), while never mutating or freezing the caller's original `initial` object.
const s1 = produce(initial, (draft) => {
  draft.todos.push({ id: 2, text: 'Swap from Immer', done: false });

  // current(draft) returns a safe detached plain copy for debugging/logging or selectors.
  const preview = current(draft);
  assert.equal(preview.todos.length, 2);
});
assert.equal(initial.todos.length, 1);
assert.equal(Object.isFrozen(s1), true);
// The returned state is a genuine scow snapshot — subsequent calls skip re-admission.
assert.equal(isSnapshot(s1), true);

// 2. Curried produce(): works directly with React `setState(produce(...))` and Redux reducers.
type Action = { type: 'toggle'; id: number } | { type: 'filter'; value: TodoState['filter'] };

const todoReducer = produce((draft: Draft<TodoState>, action: Action) => {
  if (action.type === 'toggle') {
    const todo = draft.todos.find((t) => t.id === action.id);
    if (todo) todo.done = !todo.done;
  } else {
    draft.filter = action.value;
  }
}, initial);

const s2 = todoReducer(s1, { type: 'toggle', id: 1 });
assert.equal(s2.todos[0]!.done, true);
assert.equal(s2.todos[1], s1.todos[1]);

// Returning `nothing` replaces the root state with `undefined`.
assert.equal(
  produce(s2, () => nothing),
  undefined,
);

// 3. Immer tuple patches (`[next, patches, inversePatches]`) + scow `authorize` & Standard Schema.
const [s3, patches, inversePatches] = produceWithPatches(s2, (draft) => {
  draft.filter = 'active';
});
assert.equal(s3.filter, 'active');
assert.deepEqual(patches, [{ op: 'replace', path: ['filter'], value: 'active' }]);

const validFilters = new Set(['all', 'active', 'done']);
const todoSchema: StandardSchemaV1<TodoState> = {
  '~standard': {
    version: 1,
    vendor: 'example',
    validate(v) {
      const data = v as TodoState;
      return validFilters.has(data.filter) ? { value: data } : { issues: [{ message: 'Invalid filter', path: ['filter'] }] };
    },
  },
};

// Replay with both policy authorization and Standard Schema validation.
const replayed = applyPatches(s2, patches, {
  authorize: (p) => p.path[0] === 'filter',
  schema: todoSchema,
});
assert.equal(replayed.filter, 'active');
assert.equal(applyPatches(replayed, inversePatches).filter, 'all');

// Invalid filter patch is rolled back atomically with CowError('SCHEMA').
assert.throws(
  () => applyPatches(s2, [{ op: 'replace', path: ['filter'], value: 'invalid' }], { schema: todoSchema }),
  (err: unknown) => err instanceof CowError && err.code === 'SCHEMA',
);

// 4. Isolated Immer instance with custom limits and `autoFreeze: false` for max throughput.
const fastImmer = new Immer({ autoFreeze: false, maxArrayLength: 1000 });
const fastNext = fastImmer.produce(initial, (draft) => {
  draft.filter = 'done';
});
assert.equal(Object.isFrozen(fastNext), false);
assert.equal(fastNext.filter, 'done');

console.log('immer-compat: curried reducer, current(), patches + schema, and fast Immer OK');
