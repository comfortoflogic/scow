---
name: scow-integration
description: Use when adding scow to an application, migrating a Mutative or Immer recipe, reconciling server data, replaying patches, or selecting the compiled or V8 build.
---

# Integrate scow

## Choose the operation from the input

| Caller has                                 | Use                                                                                                                                          |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Ordinary application data                  | Call `snapshot(input)` once. Keep the returned root for subsequent edits.                                                                    |
| A known edit to an owned snapshot          | Use `produce(base, draft => { ... })`. Return `undefined` and finish synchronously. An expression such as `d => d.count++` returns a number. |
| Fresh data from a server                   | Use `reconcile(previous, incoming)`. Supply `arrayKeys` when an entity can move and change in the same refresh.                              |
| A known edit that needs undo               | Use `produceWithPatches`. Replay `inversePatches` against the returned `state` using the same engine.                                        |
| An intentional whole-state reset with undo | Use `replaceRoot(base, replacement)`. Its inverse retains the prior snapshot.                                                                |

Keep a snapshot and its operations with the engine that owns it. If the app creates a `cow` with `createCow()`, use `cow.snapshot`, `cow.produce` and `cow.applyPatches` together. The top-level exports use a separate default engine.

## Preserve identity on refresh

```js
import { reconcile, snapshot } from '@comfortoflogic/scow';

const before = snapshot({
  rows: [
    { id: 'a', count: 1 },
    { id: 'b', count: 2 },
  ],
});
const after = reconcile(
  before,
  {
    rows: [
      { id: 'b', count: 3 },
      { id: 'a', count: 1 },
    ],
  },
  {
    arrayKeys: [{ path: ['rows'], field: 'id' }],
  },
);
console.assert(after.rows[1] === before.rows[0]);
console.assert(before.rows[1].count === 2);
```

Use `path: []` for a root array. Missing, duplicated or object-valued IDs fall back to matching by position. The optional synchronous Standard Schema validates the resulting values. Declare entity keys separately.

## Check the data boundary

Snapshot inputs support dense arrays, plain records and supported scalars. Published records have a null prototype (and are deeply frozen when `autoFreeze: true` is enabled; `autoFreeze` defaults to `false`). Use `Object.hasOwn(record, key)`. Use the separate immutable Map or Set for collection state and same-engine snapshots for object keys or members. Treat recipes as trusted application code. For edits received as data, use `applyPatches` with an application authorization policy when required. Its paths are arrays of record keys and numeric indices.

## Select the build for the deployed host

For a Chrome-targeted Vite client, append `'scow-v8'` to `defaultClientConditions` in `resolve.conditions`. Keep the default for Bun or a bundle served to multiple browser engines. Both builds share the same `autoFreeze` option (default `false`; opt-in `true` per engine or per call). Recipe compilation is a separate choice. Register `scowCompiler()` from `@comfortoflogic/scow/compiler` to compile eligible direct imports of `produce`. The plugin uses the host parser and preserves unsupported recipes. Check the installed package's README for its supported recipe forms.

## Work through a concrete integration

| Task                                                                   | Open this guide                                                          |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Port a reducer, type the state, debug ownership or unexpected identity | [Migration and snapshot identity](references/migration.md)               |
| Receive edits, enforce policy, undo, validate or cancel                | [Patch replay and failure handling](references/replay.md)                |
| Model a Map or Set, edit a long sequence, retain history               | [Collections and sequences](references/collections.md)                   |
| Configure a consumer build, use Oxc, diagnose a recipe that falls back | [Build targets and compiled recipes](references/builds.md)               |
| Publish asynchronous refreshes alongside local edits and subscriptions | [Application state and stale responses](references/application-state.md) |
