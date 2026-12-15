# Design & Architecture

## Transaction lifecycle

```text
External ordinary data
  │ descriptor-based admission, limits, single-Map cycle/DAG check, clone
  ▼
Owned snapshot ── private WeakMap<node, metadata>
  │
  ├─ produce(recipe) ──────────────┐
  └─ applyPatches(batch, policy) ──┤
                                   ▼
                           Private draft session
                           revocable proxies per path
                           copy on first effective write
                           live-edge dirty propagation
                                   │
                           finalize changed containers
                           cycle/limit checks + optional freeze
                           build forward + inverse patches if requested
                           commit complete result
                           revoke all proxies in finally
                                   ▼
                           Return snapshot or Change<T>
```

## Core invariants

1. **Detached ownership:** External input is never mutated or shared directly; admission clones it into engine-owned storage tracked in a private `WeakMap<object, Meta>`. When `autoFreeze: true`, every published container is frozen before return.
2. **Canonical containers:** Records have a `null` prototype and own enumerable data properties only; arrays are dense with no custom own properties.
3. **Single-transaction revocable drafts:** Every draft proxy belongs to one synchronous `Session` and is revoked in `finally` on commit or error.
4. **Live-edge propagation:** Only live original parent-child edges propagate dirtiness; detached children cannot mutate their former parent. Explicit intra-session draft moves preserve identity until finalization.
5. **DAG occurrence accounting:** Admitted DAGs preserve shared subtrees while counting logical occurrences in subtree metadata (`nodes`, `depth`, `units`, `arity`), preventing exponential expansion attacks.
6. **Atomic publication:** Patch replay validates and copies the entire batch before calling `authorize`, applies edits privately, runs optional Standard Schema v1 validation once, and publishes only on full success.

## Engine-specific layout optimizations

### Record construction (`scow-v8` vs portable)

- **Portable / JavaScriptCore (Bun):** Records use `Object.create(null)`, which starts with a fast reusable null-prototype Structure in JSC.
- **V8 (`scow-v8` condition):**
  - Up to **200 keys**: uses `Object.setPrototypeOf({}, null)` (and single-expression spread insertion for 4–200 keys), keeping V8 fast-properties hidden classes for compact memory and fast field reads.
  - Above **200 keys**: switches to `Object.create(null)` (dictionary mode), avoiding V8 transition-tree thrashing on wide copies and fast-map normalization overhead under `Object.freeze`.

### Native `Map` and `Set` backing

- **Maps:** Insertion-ordered compressed hash trie (`OrderedMap`). Under dense value-only updates (≥32 keys and ≥1/16 of the Map), modified values migrate into private 32-slot pages so subsequent updates share the key trie and copy only touched value pages.
- **Sets:**
  - Portable / JSC and large or counted V8 Sets: persistent insertion-ordered CHAMP trie (`OrderedMembers`).
  - Small V8 Sets (`≤ 256` entries under default budgets): private native `Set` behind `SetView`, cloned via `Set.prototype.difference` against an empty `Set`, auto-promoting seamlessly to the CHAMP trie past 256 entries.

### Graph admission

`Store.import` uses a fast inline path for flat records and a single call-local `Map<object, object | null>` for nested graphs (`null` marks active ancestors for cycle detection until replaced by the finished node), avoiding `WeakMap`/`WeakSet` ephemeron overhead during synchronous admission.
