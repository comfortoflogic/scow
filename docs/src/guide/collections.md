# Collections & Vectors

Because native `Map` and `Set` hold mutable internal slots that `Object.freeze` cannot lock down, plain `snapshot()` intentionally rejects them. `scow` offers two safe collection models:

1. **Native `Map` and `Set` recipes via `create()`** (immutable views backed by private ordered storage).
2. **Standalone persistent collections** (`createImmutableMap`, `createImmutableSet`, `createPersistentVector`, `createPagedSequence`).

## Native `Map` and `Set` recipes

Admit state containing native `Map` or `Set` via `create(input, recipe)`. Published views expose read methods (`size`, `has`, `get`, `keys`, `values`, `entries`, `forEach`) while hiding backing storage from `Map.prototype.set` / `Set.prototype.add`:

```ts
import { create, produceWithPatches, applyPatches } from '@comfortoflogic/scow';

const team = { id: 'core' };
const base = create(
  {
    members: new Set([{ id: 1, name: 'Ada' }]),
    scores: new Map([[team, { points: 10 }]]),
  },
  (draft) => {
    // Inside the first create() recipe you can address entries by the raw input object
    draft.scores.get(team)!.points += 5;
  },
);

// Subsequent produce() calls use the detached owned key from the published snapshot
const [teamKey] = base.scores.keys();
const change = produceWithPatches(base, (draft) => {
  for (const member of draft.members) member.name = 'Ada Lovelace';
  draft.members.add({ id: 2, name: 'Grace' });
  draft.scores.get(teamKey!)!.points += 10;
});

const restored = applyPatches(change.state, change.inversePatches);
```

- Editing an object member of a `Set` updates it in place at its existing insertion position.
- Forward and inverse patches preserve insertion order across independently admitted replicas.

## Standalone persistent collections

For explicit versioned collections with structural sharing across versions:

```ts
import { createCow, createPersistentVector } from '@comfortoflogic/scow';

const cow = createCow();
const key = cow.snapshot({ id: 'k1' });

const map = cow.createImmutableMap().set(key, 'active');
const set = cow.createImmutableSet().add(key);

// Update an owned Set member at its original insertion position
const editedSet = set.updateMember(key, (item) => {
  item.id = 'k2';
});

// Batch writes inside one transaction
const batchedMap = map.withMutations((editor) => {
  editor.set('b', 2);
  editor.delete(key);
});

// PersistentVector shares tree nodes across slice, concat, and splice
const vec = createPersistentVector([1, 2, 3, 4]);
const rotated = vec.slice(2, 4).concat(vec.slice(0, 2));
console.assert(rotated.toArray().join(',') === '3,4,1,2');
```

## Experimental paged sequence

Use `createPagedSequence(values)` when retaining many versions of a long sequence with patch replay and undo:

```ts
import { createPagedSequence } from '@comfortoflogic/scow';

const seq = createPagedSequence(Array(256).fill(0));
const edited = seq.set(128, 7);
const change = edited.spliceWithPatches(127, 2, [1, 2, 3]);
const replayed = edited.applyPatches(change.patches);
const restored = replayed.applyPatches(change.inversePatches);
```
