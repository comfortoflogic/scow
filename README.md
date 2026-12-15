# @comfortoflogic/scow 0.1.0

An independent, security-oriented TypeScript copy-on-write engine for immutable application state. Zero runtime dependencies, no Node-specific runtime APIs, ES2022 ESM, MIT licensed. See [SECURITY.md](SECURITY.md) for the security model and [benchmarks](docs/src/reference/benchmarks.md) for measured performance against Mutative and Immer.

Migrating from `secure-cow` or unscoped `scow`? Change the dependency name and all imports to `@comfortoflogic/scow`, including `@comfortoflogic/scow/compiler`. Rebuild compiled application code so it imports `@comfortoflogic/scow/compiled-runtime`. The plugin exports are `scowCompiler` and `scowOxcCompiler` (their former `secureCow*` names and the `secure-cow-v8` condition remain available as aliases).

## Install

```sh
npm install @comfortoflogic/scow
```

### Install with an AI agent

Copy and paste into Claude Code, Codex, Cursor, or Copilot:

```text
Install @comfortoflogic/scow in this project using the project package manager.
- Use `snapshot(initial)` once to admit state and `produce(state, draft => { ... })` for synchronous immutable updates (recipes must return undefined).
- Published records have a null prototype; use `Object.hasOwn(record, key)` instead of `.hasOwnProperty()`.
- `autoFreeze` defaults to `false` in core `@comfortoflogic/scow`; enable `{ autoFreeze: true }` or `createCow({ autoFreeze: true })` where runtime deep freezing is desired.
- For server refreshes, use `reconcile(prev, next, { arrayKeys })` to preserve object identity; for validated patch replay, use `applyPatches(state, patches, { authorize, schema })` with any Standard Schema v1 validator (Zod, Valibot, ArkType).
- If this is a Chrome, Electron, or Node V8 Vite build, add `'scow-v8'` to `resolve.conditions` alongside `defaultClientConditions`.
- If this codebase already uses Immer and wants a drop-in swap, import from `@comfortoflogic/scow/immer` instead.
```

## Quick start

From a development checkout with dependencies installed (`vp install`), run `vp run verify` (or `vp test` and `vp check`). This packs the package with `publint`/`attw`, checks formatting, linting, and types, runs the test suite, verifies the portable zero-globals bundle, and executes all examples.

```ts
import { snapshot, produce, produceWithPatches, applyPatches } from '@comfortoflogic/scow';

const initial = snapshot({
  accounts: [{ id: 'a', balance: 100 }],
  metadata: { version: 1 },
});

const updated = produce(initial, (draft) => {
  draft.accounts[0]!.balance -= 25;
});

console.assert(initial.accounts[0]!.balance === 100);
console.assert(updated.accounts[0]!.balance === 75);
console.assert(initial.metadata === updated.metadata);

const change = produceWithPatches(updated, (draft) => {
  draft.accounts[0]!.balance += 10;
});

const replicated = applyPatches(updated, change.patches);
const restored = applyPatches(replicated, change.inversePatches);
```

After building, the package entry resolves to `dist/index.mjs` with declarations in `dist/index.d.mts`.

### Examples

Run all examples with `vp run examples`, or run any single example with `vpx` after packing (`vp pack`):

```sh
vp run examples
# or a single example:
vpx examples/basics.ts
```

- [basics.ts](examples/basics.ts) — `snapshot`, `produce`, structural sharing, no-op reuse, and opt-in `autoFreeze`.
- [patches-and-undo.ts](examples/patches-and-undo.ts) — `produceWithPatches`, `applyPatches`, undo via `inversePatches`, and `replaceRoot`.
- [standard-schema.ts](examples/standard-schema.ts) — Standard Schema v1 validation on `applyPatches` (with `authorize`) and `reconcile`.
- [reconcile-and-diff.ts](examples/reconcile-and-diff.ts) — keyed server-refresh reconciliation (`arrayKeys`) and `diff`.
- [collections.ts](examples/collections.ts) — native `Map`/`Set` recipes via `create()`, plus persistent `ImmutableMap`, `ImmutableSet`, and `PersistentVector`.
- [limits-and-cancellation.ts](examples/limits-and-cancellation.ts) — `createCow` resource limits and cooperative `AbortController` cancellation.
- [immer-compat.ts](examples/immer-compat.ts) — drop-in `@comfortoflogic/scow/immer` compatibility layer (curried `produce`, `current`, Immer patches + Standard Schema).

### Chrome and V8 builds

A JavaScript package condition lets the build tool choose which files to bundle. For an app targeting Chrome or another V8 host, add `scow-v8` to the resolver conditions. Keep importing from `@comfortoflogic/scow` as usual. In a Vite client build, preserve the existing client conditions:

```ts
import { defaultClientConditions, defineConfig } from 'vite';

export default defineConfig({
  resolve: { conditions: [...defaultClientConditions, 'scow-v8'] },
});
```

The condition selects the public API and the executor used by compiled recipes together, so both recognize the same snapshots. Each imported record has a null prototype before any fields are written, and is deeply frozen before publication when `autoFreeze: true` is enabled. Leave the condition unset for Bun or a single bundle served to multiple browser engines. [Design and measurements](DESIGN.md#how-the-engine-constructs-records)

## Agent skill

This repository exposes an integration skill through `.agents/skills/`:

| Skill                                                   | When to use it                                                                                             |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| [`$scow-integration`](skills/scow-integration/SKILL.md) | Add immutable updates to an app, refresh keyed data, replay patches, or configure a Chrome-targeted build. |

The integration skill includes worked migration, replay, collection and consumer-build examples. Copy the entire `skills/scow-integration/` folder into another application's `.agents/skills/` to take those guides with it.

## API

| Function                                  | Contract                                                                                                                                                                    |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `snapshot(input)`                         | Admit a root record or array, validating and copying external data into immutable canonical storage. Owned snapshots are reused.                                            |
| `reconcile(previous, incoming, options?)` | Admit incoming data and reuse equivalent old records and array elements, including moved elements. Accepts an optional synchronous Standard Schema and cancellation signal. |
| `diff(previous, next, options?)`          | Generate a frozen forward patch batch between two snapshots owned by this engine. Accepts a cancellation signal.                                                            |
| `replaceRoot(base, replacement)`          | Supply the entire next state and receive its frozen snapshot, forward patches and inverse patches. The base must belong to this engine.                                     |
| `produce(base, recipe)`                   | Mutate a private revocable draft synchronously; return an immutable snapshot. The base must belong to this engine.                                                          |
| `produceWithPatches(base, recipe)`        | Same as `produce`, also return frozen forward and inverse patch batches.                                                                                                    |
| `applyPatches(base, input, options?)`     | Validate a patch batch and apply it atomically to a private draft.                                                                                                          |
| `create(input, recipe)`                   | Admit input, including native Maps and Sets, then run one recipe.                                                                                                           |
| `createCow(options?)`                     | Create an independent engine with isolated ownership metadata, configurable limits, and optional `autoFreeze` (defaults to `false`).                                        |
| `isSnapshot(input)`                       | Check runtime ownership by this engine, including owned subtrees.                                                                                                           |

`Snapshot<T>` is deeply readonly at compile time. `Draft<T>` is mutable. A runtime-private WeakMap, rather than a publicly writable brand, checks ownership. By default `autoFreeze` is `false` for fast updates without `Object.freeze` overhead; enable runtime deep freezing per engine with `createCow({ autoFreeze: true })` or per call with `{ autoFreeze: true }` (e.g. in development or stricter boundaries). Recipes must be synchronous and return `undefined`; use block-bodied callbacks. Drafts are revoked when the recipe completes or fails. Native async recipes are rejected before invocation. Other callbacks can schedule work or produce thenables, but those effects cannot be undone and the draft is revoked.

### Refreshing state from an independent source

```ts
import { snapshot, reconcile, diff } from '@comfortoflogic/scow';

const old = snapshot([
  { id: 'a', title: 'A' },
  { id: 'b', title: 'B' },
]);
const rows = reconcile(old, [
  { id: 'b', title: 'B' },
  { id: 'a', title: 'A' },
]);
console.assert(rows[0] === old[1] && rows[1] === old[0]);
const forward = diff(old, rows);
```

Reconciliation can return the previous root for an equal refresh. It preserves field order, signed zero, repeated references and distinct objects in the incoming graph. Array lookup uses verified contents. A row that moves and changes can lose its old nested references. Standard Schema checks the final frozen state once, including an unchanged root. Standalone diff skips identical branches and follows the same value and key-order replay contract as recipe patches.

### Resetting an entire state

```ts
import { snapshot, replaceRoot, applyPatches } from '@comfortoflogic/scow';

interface Account {
  user: string | null;
  cart: string[];
}
const before = snapshot<Account>({ user: 'Ada', cart: ['book'] });
const reset = replaceRoot(before, { user: null, cart: [] });
const loggedOut = reset.state;
const restored = applyPatches(loggedOut, reset.inversePatches);
```

`before` still holds Ada’s cart. External replacement data is copied and frozen under the same rules as snapshot admission. Replacing with the identical owned root returns that root and empty patch lists. A distinct root produces one operation per direction, even when its values compare equal. Keeping the inverse patch keeps the previous snapshot reachable.

### Experimental paged sequence

Use `createPagedSequence(values)` to keep many versions of a long sequence. It copies admitted input into frozen pages of 128 elements. An indexed write copies the page and the array of page references. A nonempty sequence adds one level of depth and one node per page compared with a flat array. For example, a scalar sequence needs `maxDepth` of at least 2. The sequence accepts the same element types and maximum logical length as a default-engine array.

```ts
import { createPagedSequence } from '@comfortoflogic/scow';

const original = createPagedSequence(Array(256).fill(0));
const edited = original.set(128, 7);
const change = edited.spliceWithPatches(127, 2, [1, 2, 3]);
const replayed = edited.applyPatches(change.patches);
const restored = replayed.applyPatches(change.inversePatches);
console.assert(original.get(128) === 0 && restored.get(128) === 7);
console.assert(replayed.length === 257 && replayed.toArray()[129] === 3);
```

Use `setWithPatches` or `spliceWithPatches` for replay and undo. Use `set` or `splice` when you only need the next version. Indices and delete counts must be nonnegative integers within bounds. A splice can append at `length`. An unaligned insertion or deletion repacks later pages. Each `toArray()` allocates and freezes a flat array and shares its immutable elements.

Replay patches on the matching paged base. Paths and authorization callbacks see page coordinates. For example, `[1, 0]` addresses logical index 128. A length-changing splice may replace a suffix of entire pages. The patch layout is experimental.

## Data model and semantics

On an ordinary draft array, `draft.ids.indexOf(id)` can search the frozen backing array directly when it contains only scalar values and the recipe has not edited it. The draft exposes a shared search function, so `draft.ids.indexOf === Array.prototype.indexOf` is false. Published arrays, and drafts with cancellation or allocation tracking enabled, expose the native method.

Supported leaves: `null`, `undefined`, booleans, finite numbers (including `-0`), strings. Supported containers: dense ordinary arrays and own enumerable data-only records with `Object.prototype` or null prototype on admission. Output records always have a null prototype; output arrays have the ordinary array prototype. When `autoFreeze: true` is enabled on the engine or call, every newly published container is deeply frozen (default `autoFreeze: false` relies on `Snapshot<T>` compile-time readonly types, private ownership, and copy-on-write isolation). Supported native array methods are exposed through drafts, including `push`, `pop`, `splice`, `sort`, `reverse`, `map`, `filter` and iteration. ES2023 array methods are available only when supported by the host. Draft proxies intentionally report a null prototype, so `draftArray instanceof Array` is false while `Array.isArray(draftArray)` is true.

The plain `snapshot()` boundary rejects accessor descriptors, symbol keys, non-enumerable record properties, functions, BigInt, non-finite numbers, sparse arrays, custom array properties, custom prototypes, cycles, and ordinary Date/Map/Set/TypedArray/ArrayBuffer/class instances. The keys `__proto__`, `constructor`, and `prototype` are reserved throughout the data model. External ordinary data is copied on admission and assignment. Cross-realm ordinary objects need to be decoded/copied inside the destination realm first. Exotic objects with spoofed prototypes may be normalized as plain data or rejected; the engine does not preserve hidden internal slots or authenticate arbitrary objects.

Immutable DAGs are supported: admission preserves repeated references to the same external object, and unchanged snapshots may share nodes. On later transactions, distinct occurrences in an existing DAG draft independently (value/path semantics). Explicitly moving or assigning a live draft within one recipe preserves that draft's identity for the recipe, permitting native array reordering. Aliasing across a patch round trip is not a guaranteed identity property. Cycles cannot be published. An external object containing a live or revoked engine draft is rejected; direct assignment of a live draft from the same transaction is permitted.

Reading alone creates only lazy proxy nodes. No-op transactions return the exact old snapshot, including writes restored to their original values/order when final references are unchanged. Untouched branches retain identity. Only changed containers and ancestors are copied; their widths still matter. A sparse intermediate array is allowed for native array methods, but publication requires density. `defineProperty`, prototype mutation, and extension-state mutation on drafts are forbidden. There is no `original()` or `unsafe()` API.

## Patch protocol

This is a typed in-memory protocol, not RFC 6902/JSON Pointer. A path is an array of string record keys and nonnegative integer array indices, with no coercion. No serialization or JSON dependency is required.

```ts
import type { Patch } from '@comfortoflogic/scow';

const patches: readonly Patch[] = [
  { op: 'set', path: ['accounts', 0, 'balance'], value: 80 },
  { op: 'splice', path: ['accounts'], index: 1, deleteCount: 0, items: [{ id: 'b', balance: 50 }] },
];
```

- `set`: write a record property (new or existing) or replace an existing array element.
- `remove`: delete an existing record property. Array deletion uses `splice`.
- `splice`: target an array, validate its range, replace a contiguous range with admitted items. An empty path targets a root array.
- `{ op: 'replaceRoot', path: [], value }` replaces the entire state with the admitted record or array. The policy sees this operation before application. Later paths in the same batch address the new root. A denied or invalid operation aborts the whole batch. Empty-path `set` and `remove` remain invalid.
- Patch field sets are exact. Generated patches preserve object key insertion order. A reorder may require additional remove/set operations.
- Patches are value transformations, not an identity-preserving graph encoding. Arrays with equal length are diffed by position; length changes use a common-prefix/suffix splice. Patches and their inverse describe net state changes, not a journal of every individual recipe operation.
- Patches assume the matching base. The caller supplies any version checks, signatures, conflict resolution and business rules.

### Authorization

```ts
const next = applyPatches(initial, patches, {
  authorize: (patch) => patch.path[0] === 'accounts',
});
```

The engine validates the entire batch and copies external paths and values before the first authorization call. A malformed operation anywhere in the batch causes zero policy calls. Once admission succeeds, the optional trusted synchronous callback receives each frozen operation in order and must return exactly `true`. Editing the original batch inside the callback cannot change later operations.

After each approval, the engine checks the target and range against the current draft. An earlier operation can create the target for a later one. A denial or error discards all edits. Any effects the callback performed remain visible. Policies must account for subtree replacement, whole-array splices, index shifting and application invariants.

### Optional schema validation

Pass your application's Standard Schema v1 validator to check the final frozen state once, including when the batch is empty. Omit `schema` to use ordinary replay. You can combine it with `authorize` to check both permission for each edit and the final values.

```ts
const next = applyPatches(initial, patches, { schema: accountSchema });
```

Use a synchronous schema that preserves the data. A fresh copy with identical values and key order passes. A conversion such as turning `"12"` into `12` rejects the batch. Schema-reported failures throw `CowError` with code `SCHEMA` and the vendor's `issues`, including field paths.

## Resource limits

| Limit                                                |    Default |
| ---------------------------------------------------- | ---------: |
| Max values, counting DAG occurrences                 |  1,000,000 |
| Max container depth                                  |        128 |
| Max keys per record                                  |    100,000 |
| Max array length                                     |    100,000 |
| Max individual string/key UTF-16 units               |  1,000,000 |
| Max total key/string UTF-16 units                    | 16,000,000 |
| Max logical work units per call                      | 10,000,000 |
| Max allocation slots per call (`maxAllocationSlots`) |  Unlimited |
| Max patches per batch/direction                      |     50,000 |

Use `createCow({ maxDepth: 32, maxPatches: 128, maxArrayLength: 4096 })` to restrict an engine. The configured depth is hard-capped at 256 for recursive operations. `maxOperations` is a logical budget, not a wall-clock, heap, or CPU limit; external objects already exist in memory, and some native calls may allocate before the library can check their sizes. The budget counts many engine operations, shallow-copy widths, scans, and patch processing. It cannot stop arbitrary recipe code or hostile Proxy traps.

Set `createCow({ maxAllocationSlots: 50_000 })` to cap the storage the library allocates during one call. Copying a 10,000-element array uses 10,001 slots for the copy alone. Reverting the edit still counts that copy. Patch replay, schema comparison and undo generation share the calling operation's allowance. Use `cow.createPagedSequence(values)` to apply the engine's limits to page operations. Exhaustion throws `CowError` with code `LIMIT` and revokes the transaction's drafts. JavaScript controls actual heap usage.

### Cancelling a call

Pass `{ signal: controller.signal }` as the last argument to a native or paged state operation. Patch replay accepts `signal` alongside `authorize` and `schema`.

```ts
const controller = new AbortController();
const next = produce(
  base,
  (draft) => {
    draft.count++;
    if (discardEdit()) controller.abort();
  },
  { signal: controller.signal },
);
```

An already-aborted signal stops the call before input inspection or callback execution. If the recipe above aborts, the call throws `CowError` with code `CANCELLED`, discards the edit and revokes its drafts. Nested calls receive cancellation only when passed the same signal. Calls are synchronous. A timer on the same thread can run after control returns to the event loop.

## Files

- `src/index.ts`: public API, ownership checks, transaction lifetime.
- `src/types.ts`: public types, patch protocol and structured errors.
- `src/data.ts`: data admission, immutable ownership, aggregate metadata, limits, and canonical copying.
- `src/session.ts`: revocable proxy drafts, lazy copy-on-write, safe patch traversal, finalization.
- `src/patch.ts`: structural diff, inverse patches, strict patch admission and policy hook.
- `test/`: functional, security, deterministic randomized reference-model and compile-time tests; portable ESM smoke test.
- `examples/`: standalone runnable TypeScript examples.
- `docs/`: Rspress documentation site.
- `SECURITY.md`, `DESIGN.md`: trust boundaries, design invariants, and architecture.

See `SECURITY.md` before using this with agent-generated inputs. This implementation is intentionally independent of Mutative and does not claim compatibility with its public API or performance.

### Matching entity arrays

Use `arrayKeys: [{ path: ['rows'], field: 'id' }]` to keep matching the same row when it moves **and** changes. A root array uses `path: []`. Numeric path segments address array positions. A declared field must contain a scalar to match across positions. Missing fields, object-valued IDs, and IDs repeated in either input fall back to the row at that position. Use a separate `schema` option for synchronous Standard Schema validation.

The keyed fast path and the general matcher share the same work and allocation limits. If a later field requires general matching, the engine also charges the work already spent on earlier rows.

### Immutable collections

```ts
import { createCow } from '@comfortoflogic/scow';

const cow = createCow();
const key = cow.snapshot({ id: 1 });
const map = cow.createImmutableMap().set(key, { name: 'Ada' });
const names = cow.createImmutableSet().add('Ada');
const users = cow.createImmutableSet().add(key);
const editedUsers = users.updateMember(key, (user) => {
  user.id = 2;
});
const rows = cow.createPersistentVector([1, 2, 3]);
const reordered = rows.slice(1, 3).concat(rows.slice(0, 1));
```

Map and Set keep JavaScript insertion order. Use the same engine's snapshot for an object key or member. Scalars use native key equality. Map values pass through ordinary admission. A set or map edit returns a new version, and iteration over an earlier version still sees its original order. Use `withMutations(edit => { ... })` for several writes with a single transaction. An editor closes when its callback returns or throws.

`updateMember` edits an owned object at its current position. The new Set contains the edited snapshot identity. The old Set still contains the original member. An absent same-engine member skips the recipe, and an unchanged edit returns the original Set.

A batch that changes a value and restores it may return a new collection version. Iterating with `for…of` uses one operation budget for the traversal. Each advance spends from that budget. The iterator accepts no cancellation signal.

Vectors support indexed get and set, half-open slice ranges, same-engine concatenation, splice and transient indexed writes. Complete interior tree nodes can be shared across unaligned slices and joins. `toArray()` returns a frozen flat array. The earlier paged sequence remains available with its own patch contract.

### Compiling recipes at build time

```ts
import { scowCompiler } from '@comfortoflogic/scow/compiler';

export default { plugins: [scowCompiler()] };
```

The Vite/Rollup-compatible plugin uses the host's parser. It recognizes direct imports of `produce`, including named aliases. A block can assign one or more scalar literals, delete a record field, increment a numeric field or array item with standalone `++` or `+= 1`, push one scalar, pop one array item, or select one such operation per branch of a field-truthiness test. Compiled sites update owned snapshots without allocating proxies. Calls involving captured expressions, unsupported statement combinations, shadowed bindings, or explicit options keep their runtime recipes. A shape mismatch runs the original recipe once. [End-to-end build tests](test/compiler.test.mjs)

A standalone shift also compiles. Write `produce(state, d => { d.rows.shift(); })` when the caller discards the removed row. The same form works on a root array. An empty array preserves the original snapshot. A recipe that uses the removed value, runs another statement, or shifts conditionally uses ordinary drafts.

### Using an existing Oxc build host

A build that already uses Oxc can pass its parser to the compiler. Register the plugin after the host has removed TypeScript syntax. The plugin parses emitted JavaScript using the original filename. Parser errors and unsupported recipes leave the original code in place. The build host supplies Oxc. [Oxc parser API](https://oxc.rs/docs/guide/usage/parser)

```js
import { parseSync } from 'oxc-parser'; // Provided by your build host.
import { scowOxcCompiler } from '@comfortoflogic/scow/compiler';

export default { plugins: [scowOxcCompiler(parseSync)] };
```

To run the bundled recipe tests against your installed parser, set `OXC_PARSER` to its absolute module path and run `vp test` from this checkout.

### Native Set recipes

Use `create` to admit a native Set, either at the root or inside application state. It detaches the input. The first recipe can identify members by their input objects. On subsequent edits, use the published member or its draft. Iteration follows insertion order, including when a member is edited. Published Sets expose membership, size, iterators and `forEach`.

```ts
import { create, produceWithPatches, applyPatches } from '@comfortoflogic/scow';

const base = create({ users: new Set([{ id: 1 }]) }, () => {});
const change = produceWithPatches(base, (draft) => {
  for (const user of draft.users) user.id++;
  draft.users.add({ id: 3 });
});
const restored = applyPatches(change.state, change.inversePatches);
// [...restored.users] contains the original user with id 1.
```

Set splice positions count from zero in insertion order. Forward and inverse patches can be applied on a separately admitted equivalent base with the same order. A value containing new Sets carries their positions in the optional `sets` patch field. This keeps the payload representable as ordinary arrays and records. Choose a transport that also preserves any scow scalars you use, including `undefined` and negative zero.

### Native Map recipes

Use `create` to admit a Map at the root or inside application state. Keys can be supported scalar values or objects. scow copies an input object key and freezes the copy. The first recipe can look up the original key. Later calls use the key from the published Map. Values returned by `get`, `values`, `entries` and `forEach` can be edited inside a recipe.

```ts
import { create, produceWithPatches } from '@comfortoflogic/scow';

const customer = { id: 7 };
const balances = create(new Map([[customer, { amount: 10 }]]), (draft) => {
  draft.get(customer)!.amount += 5;
});
const [key] = balances.keys();
const change = produceWithPatches(balances, (draft) => {
  draft.get(key!)!.amount += 1;
});
```

A published Map exposes read methods and preserves insertion order. Updating a value keeps its key in place. Deleting and reinserting a key moves it to the end. Use `createImmutableMap()` for the separate versioned Map API. `snapshot()` continues to accept plain data.

### Optional Immer compatibility layer

Import from `@comfortoflogic/scow/immer` for a drop-in Immer migration path without pulling compatibility code into the core `@comfortoflogic/scow` entry point:

```ts
import { produce, produceWithPatches, applyPatches, current, nothing, Immer } from '@comfortoflogic/scow/immer';

// Direct & curried produce (auto-admits plain objects; autoFreeze defaults to true to match Immer)
const next = produce({ count: 1 }, (draft) => {
  draft.count++;
});

const increment = produce((draft: { count: number }) => {
  draft.count++;
});

// Immer tuple & patch format (`add` / `replace` / `remove`), with optional scow authorize/schema
const [updated, patches, inversePatches] = produceWithPatches(next, (draft) => {
  draft.count += 5;
});
const restored = applyPatches(updated, inversePatches);
```

- Shares `@comfortoflogic/scow`'s default ownership store (including under the `scow-v8` build condition), so snapshots interoperate directly with `reconcile`, `diff`, and `isSnapshot` with zero re-admission after the first call.
- Includes `produce` (named and default export, direct & curried with extra args), `produceWithPatches`, `applyPatches` (accepting optional `{ authorize, schema, signal, autoFreeze }`), `Immer`, `setAutoFreeze`, `enableMapSet`, `enablePatches`, `nothing`, `isDraft`, `isDraftable`, `current` (returns a safe detached copy), `freeze`, `castDraft`, and `castImmutable`.
- Preserves `SECURITY.md` boundaries: reserved keys (`__proto__`, `constructor`, `prototype`), accessors, cycles, and arbitrary class instances/`immerable` are rejected, drafts revoke on exit, and `original()` is intentionally omitted. [Worked example](examples/immer-compat.ts)
