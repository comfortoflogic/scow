# API Reference

## Core entry (`@comfortoflogic/scow`)

| Export                                       | Contract                                                                                                                                                                                           |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `snapshot(input, options?)`                  | Validate and copy plain external data into an owned canonical snapshot. Owned snapshots are reused.                                                                                                |
| `produce(base, recipe, options?)`            | Run a synchronous recipe over a revocable draft and return the next snapshot. `base` must belong to this engine.                                                                                   |
| `produceWithPatches(base, recipe, options?)` | Like `produce`, returning `{ state, patches, inversePatches }`.                                                                                                                                    |
| `applyPatches(base, patches, options?)`      | Validate a patch batch and apply it atomically with optional `authorize`, Standard Schema v1 `schema`, `signal`, and `autoFreeze`.                                                                 |
| `reconcile(previous, incoming, options?)`    | Admit incoming plain data while reusing equivalent prior records and moved array elements (`arrayKeys`, `schema`, `signal`, `autoFreeze`).                                                         |
| `diff(previous, next, options?)`             | Generate a frozen forward patch batch between two same-engine snapshots.                                                                                                                           |
| `replaceRoot(base, replacement, options?)`   | Replace the entire root state and return `{ state, patches, inversePatches }`.                                                                                                                     |
| `create(input, recipe, options?)`            | Admit input (including native `Map` and `Set`) and run one recipe.                                                                                                                                 |
| `createCow(options?)`                        | Create an isolated engine with its own ownership table, custom limits, and default `autoFreeze` (defaults to `false`).                                                                             |
| `isSnapshot(value)`                          | Runtime check for ownership by this engine (including owned subtrees).                                                                                                                             |
| `createImmutableMap()`                       | Create an empty persistent insertion-ordered `ImmutableMap`.                                                                                                                                       |
| `createImmutableSet()`                       | Create an empty persistent insertion-ordered `ImmutableSet`.                                                                                                                                       |
| `createPersistentVector(values?)`            | Create a persistent vector supporting `get`, `set`, `slice`, `concat`, `splice`, `withMutations`, and `toArray`.                                                                                   |
| `createPagedSequence(values?)`               | Experimental 128-element paged sequence with `set`, `splice`, `setWithPatches`, `spliceWithPatches`, and `applyPatches`.                                                                           |
| `CowError`                                   | Structured error class with `code` (`'TYPE' \| 'KEY' \| 'CYCLE' \| 'LIMIT' \| 'DRAFT' \| 'RECIPE' \| 'OWNERSHIP' \| 'PATCH' \| 'AUTHORIZATION' \| 'SCHEMA' \| 'CANCELLED'`) and optional `issues`. |

### Operation options

```ts
interface OperationOptions {
  readonly signal?: { readonly aborted: boolean };
  readonly autoFreeze?: boolean;
}

interface ApplyOptions extends OperationOptions {
  readonly authorize?: (patch: Patch) => boolean;
  readonly schema?: StandardSchemaV1;
}

interface ReconcileOptions extends OperationOptions {
  readonly arrayKeys?: readonly { readonly path: Path; readonly field: string }[];
  readonly schema?: StandardSchemaV1;
}
```

## Immer compat entry (`@comfortoflogic/scow/immer`)

| Export                                  | Contract                                                                                                                                                   |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `produce` _(named & default)_           | Direct `produce(base, recipe, patchListener?)` or curried `produce(recipe, defaultBase?)`. Auto-admits raw inputs; defaults to `autoFreeze: true`.         |
| `produceWithPatches`                    | Direct or curried, returning Immer's `[nextState, patches, inversePatches]` tuple (`add` / `replace` / `remove`).                                          |
| `applyPatches(base, patches, options?)` | Atomically apply Immer patches with optional `{ authorize, schema, signal, autoFreeze }`.                                                                  |
| `Immer`                                 | Isolated Immer-compatible class (`new Immer({ autoFreeze?, ...limits })`) with bound `.produce`, `.produceWithPatches`, `.applyPatches`, `.setAutoFreeze`. |
| `setAutoFreeze(bool)`                   | Configure default `autoFreeze` for module-level `/immer` functions (defaults to `true`).                                                                   |
| `current(draft)`                        | Return a safe detached plain copy of a live draft's current state.                                                                                         |
| `nothing`                               | Sentinel symbol returned from a recipe to replace root state with `undefined`.                                                                             |
| `isDraft(v)` / `isDraftable(v)`         | Check whether a value is a live draft or an admissible container.                                                                                          |
| `freeze(obj, deep?)`                    | Shallow or deep `Object.freeze` helper.                                                                                                                    |
| `castDraft` / `castImmutable`           | Zero-cost TypeScript cast helpers.                                                                                                                         |
| `enableMapSet()` / `enablePatches()`    | Migration no-ops (both are always enabled).                                                                                                                |

## Compiler entries

- `@comfortoflogic/scow/compiler`: `scowCompiler()`, `scowOxcCompiler(parseSync)` (plus `secureCowCompiler` / `secureCowOxcCompiler` aliases).
- `@comfortoflogic/scow/compiled-runtime`: `preparePlan(plan)`, `executeCompiled(base, fallbackRecipe, plan, options?)`.
