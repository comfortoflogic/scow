# Choose a collection representation

| The caller needs                                             | Representation and cost to account for                                                                                                    |
| ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Native indexing, array methods and ordinary snapshot patches | Dense array in a snapshot. Editing one slot can copy the whole array.                                                                     |
| Keyed lookups or membership with stable insertion order      | `createImmutableMap` or `createImmutableSet`. Keep the wrapper as its own versioned state.                                                |
| Frequent edits, cuts or joins in long sequences              | `createPersistentVector`. Indexed updates copy a tree path and slices or joins can share interior nodes.                                  |
| Indexed sequence edits with replayable patches               | Experimental `createPagedSequence`. A point edit copies the affected page and page references; a misaligned splice can repack the suffix. |

For a native Map recipe, use `create` and edit the value returned by `draft.map.get(key)`. The first recipe recognizes the raw object key. Retain its published key for future lookups. A positional value patch preserves the receiving Map’s key identity. [Map example](../../../README.md#native-map-recipes)

For recipes that use native Set operations, admit the input with `create`. The resulting frozen view supports `size`, `has`, iteration and `forEach`. A later `produce` can add, delete or edit members. Use `produceWithPatches` to replay or undo those edits by insertion position.

A frozen native Map or Set can still mutate its internal contents. The plain `snapshot()` boundary rejects both. Adding an immutable collection wrapper to an ordinary snapshot also falls outside the plain-data model. Expose a conversion at the application boundary when a downstream consumer needs plain data.

## Keys, batches and iteration

```js
import { createCow } from '@comfortoflogic/scow';

const cow = createCow();
const ada = cow.snapshot({ id: 1 });
const first = cow.createImmutableMap().set(ada, { name: 'Ada' }).set('guest', { name: 'Guest' });
const second = first.withMutations((edit) => {
  edit.delete(ada);
  edit.set(ada, { name: 'A. Lovelace' });
});
console.assert(first.get(ada).name === 'Ada');
console.assert([...second][0][0] === 'guest' && [...second][1][0] === ada);
const team = cow.createImmutableSet().add(ada);
console.assert(team.has(ada) && team.delete(ada).size === 0);
const editedTeam = team.updateMember(ada, (member) => {
  member.id = 2;
});
console.assert(editedTeam.values().next().value.id === 2 && team.has(ada));
```

Look up object keys or members using their same-engine snapshot identity. Two independently admitted `{ id: 1 }` objects are distinct keys. Prefer a scalar ID when domain equality means “same ID”. Values written into a Map go through ordinary admission. A batch editor is synchronous and closes when its callback ends. Restoring the original contents within a batch can still publish a distinct version. A Map or Set iterator traverses its retained version in insertion order and uses one work budget for its whole traversal.

## Migrate a Set of editable entities

If membership follows a unique application ID and changing a title should keep the row's position, store IDs in the Set and details in a Map. Both wrappers are independently versioned. Publish them together from the app after both operations succeed. The example uses a frozen pair at the store boundary.

```js
import { createCow } from '@comfortoflogic/scow';

const cow = createCow();
const input = new Set([
  { id: 'a', title: 'Inbox' },
  { id: 'b', title: 'Later' },
]);
const ids = cow.createImmutableSet().withMutations((draft) => {
  for (const row of input) draft.add(row.id);
});
if (ids.size !== input.size) throw new Error('Entity IDs must be unique');
const rows = cow.createImmutableMap().withMutations((draft) => {
  for (const row of input) draft.set(row.id, row);
});
const first = Object.freeze({ ids, rows });
const edited = Object.freeze({ ids: first.ids, rows: first.rows.set('a', { id: 'a', title: 'Archive' }) });
console.assert(edited.ids === first.ids && [...edited.ids].join(',') === 'a,b');
console.assert(first.rows.get('a').title === 'Inbox' && edited.rows.get('a').title === 'Archive');
console.assert(edited.rows.get('b') === first.rows.get('b'));
```

Choose this model only if distinct source objects with the same ID represent a conflict. For object-identity membership, retain the admitted object handles described above. If an external consumer requires a native Set of records, build it at that boundary with `new Set(Array.from(edited.ids, (id) => edited.rows.get(id)))`. That conversion visits every member. Include it in an application benchmark when it runs on every edit.

## Slice a vector or replay a paged edit

```js
import { createPersistentVector, createPagedSequence } from '@comfortoflogic/scow';

const v = createPersistentVector([10, 20, 30, 40]);
const rotated = v.slice(2, 4).concat(v.slice(0, 2));
const edited = rotated.withMutations((e) => {
  e.set(0, 31);
  e.set(1, 41);
});
console.assert(edited.get(0) === 31 && v.get(2) === 30 && rotated.get(0) === 30);

const pages = createPagedSequence(Array(256).fill(0));
const c = pages.setWithPatches(128, 7);
const replayed = pages.applyPatches(c.patches);
console.assert(replayed.get(128) === 7 && replayed.applyPatches(c.inversePatches).get(128) === 0);
```

Vector slice ranges exclude the stop index. Concatenate vectors from the same engine. Use `get(i)` for a point lookup and `toArray()` when a consumer needs a frozen flat array. Repeated conversion costs a full materialization. The sequential vector iterator in the benchmark is experimental and absent from the shipped vector interface.

Paged sequences have 128-element pages. For policies on paged patches, logical index 128 occupies `[1, 0]`. A splice may emit changes to whole pages. Replay against the matching paged base and verify length and boundary indices after undo.
