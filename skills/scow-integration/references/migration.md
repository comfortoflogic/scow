# Port a reducer and verify its observable behavior

## Start with one state boundary

Find where external data enters the app. Admit it there with `snapshot`. Store the returned root and pass it to subsequent edits. When a function deliberately accepts either external or owned input and immediately edits it, use `create(input, recipe)`. Repeatedly admitting the original raw input creates independent snapshots. `Object.isFrozen` only tells you about freezing. Use the owning engine's `isSnapshot` to check ownership.

During a Mutative or Immer migration, identify each recipe's input, return value, collection types and patch consumers before changing the import. Convert expression bodies to blocks, finish asynchronous work before opening a draft, and move external effects outside the recipe. A recipe that formerly returned a replacement value needs an explicit root replacement. A callback that merely increments a counter should fall through with no return value.

```js
import { createCow } from '@comfortoflogic/scow';

const cow = createCow();
const contact = { visits: 0 };
const before = cow.snapshot({ primary: contact, backup: contact });
const after = cow.produce(before, (draft) => {
  draft.primary.visits++;
});

console.assert(before.primary === before.backup);
console.assert(after.primary.visits === 1 && after.backup === before.backup);
console.assert(cow.produce(after, () => {}) === after);
console.assert(contact.visits === 0);
```

This example exercises an alias: two paths initially reference one object. Admission preserves that relationship. A write through one path copies its occurrence. If the application's domain requires every reference to an entity to see one edit, store entities once by ID and refer to them by ID elsewhere.

## Check the input and type model

Use a typed root such as `snapshot<Account>({ user: null, cart: [] })` when inference would make an empty collection or nullable field too narrow. Use `Snapshot<T>` for read-only component inputs and `Draft<T>` inside synchronous editing helpers. Runtime admission still checks descriptors and limits. Supported leaves include `undefined`, finite numbers and signed zero. A JSON round trip can discard or change these values.

Use dense arrays and plain records with enumerable own string data fields. Convert domain classes, Date values and binary data at an explicit application boundary. Accessors, symbol keys, custom prototypes, cycles and reserved keys (`__proto__`, `prototype`, `constructor`) fail admission. On a draft, use `Array.isArray` to identify arrays. On published records, use `Object.hasOwn` to inspect fields.

## Choose a refresh or reset

For fresh server data, compare the incoming order and values to the reconciled result and check reference equality on selected unchanged branches. With per-path `arrayKeys`, test a moved **and edited** entity as well as duplicate or missing IDs. Reconciliation can preserve an entire previous root on an equal refresh. For a logout or explicit reset, use `replaceRoot` and retain the returned inverse only as long as undo is available. For two already-owned roots, use `diff` to generate forward patches. Test replay by value and key order; a patch round trip may change aliases.

## Run the old and new reducer side by side

Run this example in a migration test in an application that already uses Mutative. For an Immer app, use `import { produce as legacyEdit } from 'immer'` for the first import. Keep the two initial states independent. The legacy reducer accepts plain data. The port admits the initial state once and keeps the returned snapshot between actions.

```js
import { create as legacyEdit } from 'mutative';
import { snapshot, produce, replaceRoot } from '@comfortoflogic/scow';
import assert from 'node:assert/strict';

const initial = () => ({ items: [{ id: 'a', qty: 1 }], currency: 'EUR' });
function applyQuantity(draft, action) {
  const item = draft.items.find((row) => row.id === action.id);
  if (item) item.qty = action.qty;
}
function previous(state, action) {
  if (action.type === 'reset') return initial();
  return legacyEdit(state, (d) => applyQuantity(d, action));
}
function migrated(state, action) {
  if (action.type === 'reset') return replaceRoot(state, initial()).state;
  return produce(state, (d) => applyQuantity(d, action));
}

let old = initial();
let owned = snapshot(initial());
for (const action of [{ type: 'quantity', id: 'a', qty: 3 }, { type: 'quantity', id: 'missing', qty: 1 }, { type: 'reset' }]) {
  const before = owned;
  const oldQuantity = before.items[0].qty;
  old = previous(old, action);
  owned = migrated(before, action);
  // Compare plain values because published scow records have a null prototype.
  assert.deepStrictEqual(structuredClone(owned), structuredClone(old));
  assert.equal(before.items[0].qty, oldQuantity);
  if (action.id === 'missing') assert.equal(owned, before);
}
```

Extend the action list with the application's actual boundary cases. Assert reference equality separately for subtrees used by selectors. If the reducer emits patches, replay **each library's own** forward and inverse batches against its own states, then compare the resulting values. Consumers of already persisted legacy patches need a versioned reader or an explicit migration before switching writers.

## Diagnose failed ports

| Symptom                                        | Check                                                                                                                                                                        |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `OWNERSHIP` on an edit                         | Compare `cow.isSnapshot(base)` at creation and consumption. Keep one engine or explicitly admit data into the receiving engine.                                              |
| `RECIPE` or a revoked proxy                    | Look for a returned assignment, expression-bodied increment, thenable, or a draft captured by deferred work. Pass final snapshots beyond the call.                           |
| Unchanged selectors rerender                   | Check whether each update starts from raw input, resets the entire root, or reconstructs rows without their declared ID path. Assert root and sibling identities separately. |
| Undo restores values with different references | Check whether the app depends on alias identity across replay. Model required relationships explicitly.                                                                      |
