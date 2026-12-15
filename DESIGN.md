# Engine design and implementation milestones

## Architecture

```text
External ordinary data
  │ descriptor-based admission, limits, clone, freeze
  ▼
Owned immutable snapshot ── private WeakMap<node, metadata>
  │
  ├─ produce(recipe) ───────────────┐
  └─ applyPatches(message, policy) ──┤
                                    ▼
                            Private draft session
                            revocable proxies per path
                            copy on first effective write
                            live-edge dirty propagation
                                    │
                            finalize changed containers
                            graph checks + freeze
                            build forward + inverse patches if requested
                            commit the complete result
                            revoke all proxies
                                    ▼
                            Return snapshot or change with patches
```

The original external input is not frozen or shared: admission clones it into owned canonical storage. Subsequent transactions reuse owned immutable branches. The snapshot type is branded at compile time, but the runtime membership test is an engine-private WeakMap. Child metadata records aggregate node count, nesting height, string units and arity; changed container finalization can validate unchanged subtrees without walking their descendants. Mutable shallow copies are not exposed as direct references.

## Invariants

1. Every owned container is detached from caller inputs and frozen when `autoFreeze: true` is enabled (`autoFreeze` defaults to `false`); every own child is a supported scalar or another owned container.
2. Canonical records have a null prototype and contain only admitted own enumerable data properties; canonical arrays are dense, with no extra own keys except length.
3. A session proxy is revocable and belongs to exactly one transaction. Raw external values are admitted immediately; engine drafts cannot cross sessions.
4. Copy-on-write marks live ancestor edges. Detached original edges cannot propagate changes back into their previous parent. Explicit intra-session draft moves are tracked as references and resolved during finalization.
5. A finalized graph contains no live proxies and no cycles. Finalized DAG metadata counts occurrences, preventing exponential logical expansion from sharing.
6. Patch traversal is type-aware and own-property-only. Patch application does not mutate a published snapshot. Publication is atomic at the in-memory state boundary.
7. Reference equality is used to prune diff recursion. Forward and inverse diffs are independently derived, including record key-order changes. Identity of aliases is not a patch contract.

A trusted caller can replace the whole state with `replaceRoot(base, replacement)`. Admission freezes the new root and the result carries one forward and one inverse root operation for distinct roots. During patch replay, the policy sees the frozen operation before the private session switches roots. Later operations resolve paths against that new root.

### How the engine constructs records

When importing a record, the default build creates it with `Object.create(null)`, installs its validated fields, and freezes it when `autoFreeze: true`. The opt-in `scow-v8` build uses `Object.setPrototypeOf({}, null)` up to 200 keys (keeping V8 fast-properties hidden classes) and `Object.create(null)` above 200 keys (avoiding V8 transition-tree thrashing and fast-map freeze normalization). Both constructors give the private record a null prototype before the first write, so installing a field cannot invoke an inherited setter. Callers receive the same own data properties. The choice of constructor affects how each JavaScript engine stores and reads those fields. [Snapshot importer](src/data.ts)

**Chrome 158.0.8127.88 (V8).** An object’s layout tells the engine where to find its fields. V8 gives each `Object.create(null)` record a dictionary for named properties. In a check with 64 identical one-field records, all 64 shared one layout after the field was added. Freezing took V8’s dictionary path, which copied the layout for each record. With the trial constructor, all 64 frozen snapshots shared one layout and V8 could read the field at a known offset. Three-field snapshots behaved the same way. At 1,000 fields, both constructors produced 64 dictionary layouts. [V8 object creation](https://github.com/v8/v8/blob/b601a2347f005e8bfadd32f285df97ffba5cf1bd/src/builtins/builtins-object-gen.cc#L1272-L1281) · [Freeze paths](https://github.com/v8/v8/blob/b601a2347f005e8bfadd32f285df97ffba5cf1bd/src/objects/js-objects.cc#L4709-L4774) · [Field reads](https://github.com/v8/v8/blob/b601a2347f005e8bfadd32f285df97ffba5cf1bd/src/ic/ic.cc#L1395-L1415)

**Bun 1.4.5 (JavaScriptCore).** `Object.create(null)` starts with a reusable null-prototype layout. The trial adds a prototype change. Within each construction method, all 64 frozen small snapshots shared one layout. Both methods reported 64 bytes per small object, excluding its children. The extra step is consistent with the measured creation cost, although the benchmark times the entire import. [JavaScriptCore object creation](https://github.com/oven-sh/WebKit/blob/d6375c72affe0f70222cdcb45012b10f0bf3a9d5/Source/JavaScriptCore/runtime/ObjectConstructor.cpp#L1039-L1053) · [Prototype changes](https://github.com/oven-sh/WebKit/blob/d6375c72affe0f70222cdcb45012b10f0bf3a9d5/Source/JavaScriptCore/runtime/Structure.cpp#L726-L757)

**Build selection.** On Chrome, the trial cut the time to scan 10,000 keyed entities from 1,350 to 136 µs and their retained heap from 3.66 to 1.58 MB. On Bun, retained heap differed by less than 1% across the four tested shapes, and creating a small snapshot took 13.5% longer. Consumers opt in at build time with the `scow-v8` condition. Each target builds the public API and compiled executor together around its own default store. Both use the same public types. [Configuration](README.md#chrome-and-v8-builds)

## Complexity and performance

Let `W` be the sum of widths of copied/changed containers, `D` the number of accessed draft nodes, and `N` the number of input values. Admission is O(N) in the ordinary tree case, with DAG identity memoization and bounded occurrence metadata. A no-op is O(D), without scanning a large unread subtree. A transaction with writes costs approximately O(D + W + admitted assigned data) plus revocation and operation overhead. The engine is path-local but uses ordinary JS arrays and records; changing one slot in a wide array still costs O(width). Patches add scans of changed containers and compare equal references without descending further. Moving elements with a splice costs O(elements shifted). Patch key reordering can emit O(record width) operations.

Optimization already implemented: native shallow copying for canonical arrays, own-data-only fast internal reads, maintained dense-array arity, cached scalar metadata, single-Map cycle/DAG admission, and avoidance of path-array allocation for unchanged diff elements. These optimizations depend on trusted realm intrinsics. No whole-tree validation is performed for an ordinary edit to an already owned snapshot.

## Next implementation milestones

| Priority | Work                       | Acceptance criterion                                                                                                                                                                   |
| -------- | -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P0       | Expanded security testing  | Coverage-guided fuzzing, generated adversarial graphs/patches, mutation tests, and cross-engine test matrix.                                                                           |
| P0       | Trusted wire admission     | Bounded data-only codec and version-bound mutation envelopes; no implicit JSON format.                                                                                                 |
| P0       | Independent review         | Verify invariants and test all proxy traps and alias/movement scenarios.                                                                                                               |
| P1       | Incremental metadata       | Track changed slots and aggregate metadata deltas; avoid rescanning unchanged entries in wide containers.                                                                              |
| P1       | Persistent indexed storage | Investigate chunked vectors/HAMT or specialized columnar representations for workloads where O(width) copying is unacceptable; benchmark against native arrays and existing libraries. |
| P1       | Patch efficiency           | Record dirty-path journal, compact splice handling, compare journal vs structural diff, preserve forward/inverse semantics.                                                            |
| P1       | Benchmark suite            | Real workload distributions, allocation/GC and p50/p99 latency, same semantics across Mutative, Immer and this engine.                                                                 |
| P2       | Safe collections           | Design immutable Map/Set/binary-value abstractions that never expose mutable internal slots; no silent raw references.                                                                 |

This is an independent implementation, not a fork or a source transplant. It is distributed under the MIT License (`@comfortoflogic/scow`).

## Sparse writes and independently reconstructed snapshots

Adding one field to a clean record copies its existing properties once. On commit, the engine can add the new field's size to the base totals and preserve the original collection count. This requires an owned value or scalar and no live child drafts. Further structural edits, an allocation limit, or a cancellation signal select the general traversal.

In the `scow-v8` build, the first insertion into a clean record with 4 to 200 existing fields creates the private copy and defines the new own field in one expression. The session charges the ordinary copy and clears the copy's prototype before exposing it through the draft. A signal or allocation limit selects the ordinary write path. Both paths use the same validation, draft lifetime and publication rules. [Implementation](src/draft-key.ts)

Bulk shallow copies of owned records use the same null-prototype destination as snapshot admission. Each imported empty record or array keeps its own identity and ownership entry. Its private size counts are always one node, depth one, zero string units and zero fields, so one immutable size record serves all of them.

A draft stores its first live child directly. A second child uses an overflow table. A scalar assignment to an existing slot can stay on the node while own-key enumeration and length still describe the base. Reads and descriptors see the pending value. Structural edits materialize the container. Commit can recover the base after a revert and can copy changed ancestors after resolving the live edges. For a single changed field the engine can update subtree totals by difference and pass the exact edge to patch generation. A possible reduction in the maximum sibling depth requires a scan. Calls with a finite allocation allowance keep the documented copy-at-write behavior. [Draft nodes](src/draft-node.ts) · [Finalization](src/finalize.ts)

Every transaction keeps a list of proxies to revoke. Up to eight proxies, the same list also identifies a draft passed back by the recipe. A ninth proxy builds the private lookup table from the eight existing entries. Membership still requires the exact proxy from the current transaction. [Draft lookup](src/draft-lookup.ts)

Reconciliation can return the previous root after checking values, shared references and property descriptors. When direct checks cannot resolve a change, ordinary admission supplies immutable inputs to the general matcher. Reconciliation looks up old fields by name and can recover moved array elements through verified content matches. Two identity tables preserve repeated incoming references and keep distinct incoming containers distinct. A content hash can select a candidate. Only exact bottom-up comparisons allow the candidate to become output. The tables die with the call. [Input comparison](src/equal-input.ts) · [Reconciliation](src/reconcile.ts) · [Sequence lookup](src/sequence-match.ts)

Sparse scalar writes use the first slot inline and a null-prototype overflow record for additional existing slots. On a record with an empty slot and no mutable copy, a first assignment can read the original field after checking the key length. An existing string or number of the same type proves the field belongs to the record and has no child draft. The engine validates the new value and charges the same work before checking equality. Calls with a signal or allocation limit use the general assignment path. [First scalar write](src/draft-key.ts)

Repeated writes to the same slot reuse its entry. An edit materializes when it covers the container or reaches 33 distinct slots. The dirty-child list records only newly changed original edges. Commit checks live attachment, discards reversions, and can emit a single-field patch even after several siblings reverted.
When at least two buffered replacements survive in an ordinary record, commit checks their original and final values. If each is a number and no child draft is attached, the existing node, depth and string totals still apply. The engine copies the record, flushes the buffered writes and charges the same logical work as the general scan. The V8 build spreads the original data into a private copy and clears its prototype before flushing. [Implementation](src/share-field.ts)

For a buffered number-to-number or string-to-string write through ordinary records and dense arrays, commit verifies each live edge before publishing. A string edit changes each ancestor's string-unit count by the difference in UTF-16 lengths. Commit checks the resulting total at each level. Equal-length strings and numeric replacements preserve the entire size record. A second numeric write at the record root can share the pass with a numeric leaf. Reverting every edit restores the original root. Detached edges, competing child edits, patches, cancellation and allocation tracking use the general finalizer. [Implementation](src/finish-number.ts)

One common two-field update changes a cart subtotal and an item quantity. When the completed child has the same size record as its original and the other change replaces a number, the ordinary finalizer copies the parent once and installs both results. It retains the original size record and charges the same logical work as the full scan. Patches, cancellation and allocation limits use the general scan. Small record copies use the same null-prototype constructor as admission. [Two-field commit](src/share-field.ts)

A declared entity key selects the old row independently of position. A keyed root array uses direct admission first. A record uses it after the ordinary equality check finds a difference. Direct admission follows declared array paths through records and keyed rows. One identity table covers the entire input, including a row also referenced by a sibling field. Each changed record gets a shallow copy. Each changed array publishes the private list used to inspect its rows. Incompatible layouts, unkeyed arrays that require matching, and distinct already-owned input branches use general reconciliation. [Direct keyed admission](src/keyed-refresh.ts)

In the general matcher, a newly named branch can request a call-local fingerprint index of the old graph to recover identical nested records. A hash collision can change candidate selection. Exact contents govern publication.

## Native Set recipe storage

A `create` call imports native Set members into the same ownership store as their parent. On the portable build (and for Sets above 256 members or under counted/custom operation budgets on V8), each published view holds a private ordered hash trie, the tree already used by the standalone immutable Set. On the `scow-v8` build under default budgets, small Sets (`≤ 256` members) keep a private native `Set` behind `SetView` (cloned via `Set.prototype.difference` against an empty `Set`) and automatically promote to the persistent ordered trie when crossing 256 entries. Each recipe tracks deleted base members and newly added members separately. An iterator reads surviving base members followed by the live insertion tail, so deleting and reinserting a member moves it to the end.

Finishing a single append copies the affected tree paths. Finishing an edit to one object replaces its membership key and updates its neighbors in the same position. General reorderings rebuild the ordered membership. Patch generation can reuse proof of a single append within that transaction. Other Set differences compare ordered members. A single changed object can produce a field edit at its insertion position. Membership changes use a positional splice. When a patch introduces a Set inside a value or its items list, ordinary arrays carry the members and a separate list of paths identifies precisely which arrays represent Sets.

## Native Map recipe storage

scow may copy a whole container inside a transaction. The old snapshot must keep its values and order, untouched rows must keep their identity, and private storage must stay inaccessible to callers. The unit to optimize is the complete edit. Include the first copy, later edits to its result and the memory cost when both versions remain live.

Map admission copies keys and values into the engine's existing insertion-ordered trie. Each draft tracks value writes by key, removed entries and an insertion tail. Iterators follow live membership; only values acquire writable child drafts. At commit, removals, changed values and insertions share a private trie edit token. A failed operation leaves the old root available. The final node and string totals include keys and values. If an edit may have removed the deepest child, traversal stops at the first surviving child of the old height.

An admitted Map starts with its values stored directly beside its keys. When a batch preserves membership and order and has at least 32 candidate keys and at least one sixteenth of the Map, scow moves the values that actually changed into private 32-slot pages. Each moved key keeps its position in the insertion order and records a slot in place of its old value. Later edits to these slots share the key tree. They copy the page directory once per transaction and each changed page once. Untouched pages remain shared. Deleting a key releases its slot in the new version, and deleting the last paged key releases the directory. Earlier versions keep their values and order. The first move costs memory and time, while repeated edits can keep substantially less history.

Patch paths identify Map values by insertion position. A membership change transports ordered key/value slots so independently created object keys can be replayed. A separate marker identifies nested Map payloads when encoding the change as plain data.

### Cost of editing one row and editing a thousand

Mutative copies the native Map once when it first drafts a value. Subsequent edited values are installed in that same table. Bun 1.4.5 can copy the occupied storage of a large Map in one native memory copy when the table has no deleted entries and the ordinary iteration and insertion methods apply. Chrome 158's V8 constructor consumes the Map iterator. Both strategies pay much of their storage cost on the first edit. On a fresh Map, scow copies only the affected tree paths for a single edit. In the storage-only comparison with scow's original tree, native storage won the 1,000-row edit on both hosts by under half a millisecond. Draft access, resolving edited children and publishing records also contribute to the multi-millisecond recipe gap.
