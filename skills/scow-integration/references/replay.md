# Replay, authorize and undo edits

## Choose the producer and base

Use `produceWithPatches` for one authored edit with undo. Use `diff` when both snapshots already exist. Apply a forward batch to the corresponding base, and an inverse batch to its corresponding result. Track the application version or revision separately when edits arrive out of order. An owned snapshot can still be the wrong version for a particular batch.

Patch paths are arrays. Strings address record keys, numbers address array positions. A `set` can add a record field or replace an existing array item. A `remove` deletes a record field. A `splice` targets an array with `index`, `deleteCount` and `items`; use it to insert or delete array positions. `replaceRoot` uses the empty path and its own explicit operation. Keep native, paged and third-party patch formats distinct at storage and transport boundaries.

## Apply a narrowly scoped edit

```js
import { createCow } from '@comfortoflogic/scow';

const cow = createCow({ maxPatches: 16 });
const base = cow.snapshot({ counter: 1, title: 'demo' });
const edit = cow.produceWithPatches(base, (d) => {
  d.counter++;
});
const authorize = (p) => p.op === 'set' && p.path.length === 1 && p.path[0] === 'counter';
const schema = {
  '~standard': {
    version: 1,
    vendor: 'example',
    validate: (v) =>
      Number.isInteger(v.counter) && v.counter >= 0 ? { value: v } : { issues: [{ message: 'counter must be a nonnegative integer' }] },
  },
};
const replayed = cow.applyPatches(base, edit.patches, { authorize, schema });
const undone = cow.applyPatches(replayed, edit.inversePatches, { authorize, schema });
console.assert(replayed.counter === 2 && undone.counter === 1);

let failure;
try {
  cow.applyPatches(base, [...edit.patches, { op: 'set', path: ['title'], value: 'other' }], { authorize, schema });
} catch (e) {
  failure = e.code;
}
console.assert(failure === 'AUTHORIZATION' && base.counter === 1 && base.title === 'demo');
let issue;
try {
  cow.applyPatches(base, [{ op: 'set', path: ['counter'], value: -1 }], { authorize, schema });
} catch (e) {
  if (e.code !== 'SCHEMA') throw e;
  issue = e.issues[0].message;
}
console.assert(issue === 'counter must be a nonnegative integer' && base.counter === 1);
```

Replay admits the complete batch before the first policy callback. A malformed batch therefore triggers zero authorizations. For a well-formed batch the engine authorizes each frozen operation in order, then checks its target against the evolving private draft. A later denial discards earlier edits in that batch. Keep policy callbacks free of external side effects. Check the operation, path length and segments, including whole-subtree writes and root replacement. A prefix-only allowlist can authorize more than its author intended.

Standard Schema v1 is optional on replay and reconciliation. Supply a synchronous validator that accepts or rejects the final state, including an empty batch or an unchanged refresh. A transform that changes values or key order fails; a schema rejection carries vendor issues on `error.issues`. Trusted callback exceptions can propagate directly.

## Bound work and cancel

```js
import { createCow } from '@comfortoflogic/scow';

const cow = createCow({ maxDepth: 8, maxOperations: 2000, maxAllocationSlots: 2000 });
const base = cow.snapshot({ count: 0 });
const controller = new AbortController();
let failure;
try {
  cow.produce(
    base,
    (d) => {
      d.count++;
      controller.abort();
    },
    { signal: controller.signal },
  );
} catch (e) {
  failure = e.code;
}
console.assert(failure === 'CANCELLED' && base.count === 0);
```

Set limits on the engine at creation. Use `maxNodes`, `maxDepth`, `maxObjectKeys` and `maxArrayLength` for graph shape; repeated references count by occurrence. `maxStringLength` and `maxStringUnits` bound individual and total string content. `maxOperations` counts logical work and `maxAllocationSlots` counts estimated allocation slots. Measure real latency and memory separately.

An already-aborted call stops before invoking the recipe. The engine polls during synchronous work. A timer on the same thread runs after control returns. Pass the same signal explicitly to nested calls that should cancel together. Treat an observed `CANCELLED` or exhausted transaction budget (`LIMIT`) as a failed operation. Start any retry from the owned base. For `PATCH`, inspect operation shape, index type, bounds and replay version; for `SCHEMA`, inspect the final candidate's data and the validator's issues.

## Replay an independently computed diff and a reset

```js
import { snapshot, reconcile, diff, replaceRoot, applyPatches } from '@comfortoflogic/scow';

const before = snapshot({ user: 'Ada', rows: [1, 2] });
const refreshed = reconcile(before, { user: 'Ada', rows: [2, 3] });
const replica = applyPatches(before, diff(before, refreshed));
console.assert(replica.rows.length === 2 && replica.rows[0] === 2 && replica.rows[1] === 3);
const reset = replaceRoot(refreshed, { user: null, rows: [] });
console.assert(reset.patches.length === 1 && reset.patches[0].op === 'replaceRoot');
const restored = applyPatches(reset.state, reset.inversePatches);
console.assert(restored.user === 'Ada' && restored.rows[1] === 3);
```
