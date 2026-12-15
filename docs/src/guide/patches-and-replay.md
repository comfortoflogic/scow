# Patches, Replay & Standard Schema

`scow` generates typed forward and inverse patches for sync, audit trails, and undo/redo, and validates incoming patch batches atomically with optional authorization and Standard Schema v1 checks.

## Generating patches & undo

```ts
import { snapshot, produceWithPatches, applyPatches, replaceRoot } from '@comfortoflogic/scow';

const initial = snapshot({
  title: 'Draft',
  tags: ['ts'],
  published: false,
});

const edit = produceWithPatches(initial, (draft) => {
  draft.title = 'Release notes';
  draft.tags.push('immutable');
  draft.published = true;
});

// Forward replay onto a matching base
const synced = applyPatches(initial, edit.patches);

// Undo back to the previous state
const undone = applyPatches(synced, edit.inversePatches);

// Whole-state replacement (e.g. logout or workspace reset)
const reset = replaceRoot(edit.state, { title: 'Untitled', tags: [], published: false });
const restored = applyPatches(reset.state, reset.inversePatches);
```

## Patch protocol

Paths are typed arrays of string record keys and nonnegative integer array indices (no JSON Pointer escaping or key coercion):

- `set`: write a record field (new or existing) or replace an existing array slot.
- `remove`: delete an existing record property.
- `splice`: replace a contiguous range on an array (`index`, `deleteCount`, `items`).
- `replaceRoot`: replace the entire root container (`path: []`).

## Authorization & Standard Schema v1

`applyPatches` executes in a strict atomic sequence:

1. Validate and copy the **entire** patch batch (malformed patches trigger zero callbacks).
2. Call `authorize(patch)` on each frozen patch in order; must return strictly `true`.
3. Apply all operations to a private draft session.
4. Run your synchronous **Standard Schema v1** (`~standard`) validator once on the complete candidate snapshot.
5. Publish only if every step succeeded — any failure discards all edits and leaves the base untouched.

Any Standard Schema v1 library (**Zod**, **Valibot**, **ArkType**, etc.) can be passed directly to `schema` with no adapter:

```ts
import { applyPatches, CowError, snapshot, type Patch, type StandardSchemaV1 } from '@comfortoflogic/scow';

interface Ledger {
  accounts: { id: string; balance: number }[];
  total: number;
  auditLog: string[];
}

const ledgerSchema: StandardSchemaV1<Ledger> = {
  '~standard': {
    version: 1,
    vendor: 'example',
    validate(value) {
      const data = value as Ledger;
      const sum = data.accounts.reduce((acc, a) => acc + a.balance, 0);
      return sum === data.total
        ? { value: data }
        : { issues: [{ message: `Sum (${sum}) must equal total (${data.total})`, path: ['total'] }] };
    },
  },
};

const base = snapshot<Ledger>({
  accounts: [
    { id: 'checking', balance: 100 },
    { id: 'savings', balance: 250 },
  ],
  total: 350,
  auditLog: ['opened'],
});

const transfer: readonly Patch[] = [
  { op: 'set', path: ['accounts', 0, 'balance'], value: 75 },
  { op: 'set', path: ['accounts', 1, 'balance'], value: 275 },
];

const next = applyPatches(base, transfer, {
  authorize: (patch) => patch.path[0] === 'accounts',
  schema: ledgerSchema,
});
```

- Schema failures throw `CowError` with `code: 'SCHEMA'` and preserve the validator's original `err.issues` (including field paths).
- Policy denials throw `CowError` with `code: 'AUTHORIZATION'`.
- Schemas must be synchronous and preserve data without coercing values (e.g. converting `"12"` to `12` rejects the batch).
