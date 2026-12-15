# Benchmarks

Like-for-like steady-state comparison of `@comfortoflogic/scow` against **Mutative 2.0.2** and **Immer 11.2.14** (`enableMapSet()` enabled) across **85 scenarios** from the upstream Mutative performance suite.

## Methodology

- **Runtimes:** Node.js `24.17.0` (V8, using `@comfortoflogic/scow`'s `scow-v8` build) and Bun `1.4.5` (JavaScriptCore, using the portable build).
- **Modes:** Strictly like-for-like in both **Frozen** (`autoFreeze: true` / `enableAutoFreeze: true`) and **Unfrozen** (`autoFreeze: false` / `enableAutoFreeze: false`) modes.
- **Steady-state timing:** Sequential runs per engine; every scenario warms up to steady-state JIT (`≥ 30 ms` and `≥ 32` iterations) before collecting the median of 5 timed batches (`≥ 10 ms` each).
- **Retained heap:** Sum of heap delta holding 32 independent produced versions per scenario after explicit GC (`globalThis.gc()` / `Bun.gc(true)`), verifying deep equality on every result and base immutability.

## Overall scorecard (85 scenarios)

| Quadrant                     | 3-Way #1 (`scow` / Mutative / Immer) | `scow` vs Mutative (wins / geomean) | `scow` vs Immer (wins / geomean) | Retained Heap (MiB: `scow` / Mut / Imm) |
| ---------------------------- | :----------------------------------: | :---------------------------------: | :------------------------------: | :-------------------------------------: |
| **JSC (Bun 1.4.5) Frozen**   |            **71** / 6 / 8            |   **76 / 85** (**1.59× faster**)    |  **76 / 85** (**2.20× faster**)  |        **19.96** / 23.29 / 22.44        |
| **V8 (Node 24.17) Frozen**   |           **57** / 16 / 12           |   **65 / 85** (**1.43× faster**)    |  **68 / 85** (**2.26× faster**)  |          24.62 / 21.28 / 11.71          |
| **JSC (Bun 1.4.5) Unfrozen** |           **40** / 29 / 16           |   **51 / 85** (**1.03× faster**)    |  **57 / 85** (**2.50× faster**)  |        **15.99** / 17.90 / 17.63        |
| **V8 (Node 24.17) Unfrozen** |           29 / **48** / 8            |           30 / 85 (0.76×)           |  **57 / 85** (**2.15× faster**)  |          24.01 / 20.53 / 12.39          |

> **Summary:** With `autoFreeze: true` (Immer's default), `scow` wins on both V8 (**1.43×** vs Mutative, **2.26×** vs Immer) and JSC (**1.59×** vs Mutative, **2.20×** vs Immer). With `autoFreeze: false`, `scow` leads overall on JSC (**1.03×** vs Mutative, **2.50×** vs Immer, lowest heap), beats Immer **2.15×** on V8, and trails unfrozen Mutative on V8 primarily on workloads where Mutative skips security admission or null-prototype isolation (explained below).

## Speedup by workload category (`scow` vs Mutative)

Values above `1.00×` mean `scow` is faster (geometric mean across each group):

| Category                                               | Scenarios | V8 Unfrozen | V8 Frozen | JSC Unfrozen | JSC Frozen |
| ------------------------------------------------------ | --------: | ----------: | --------: | -----------: | ---------: |
| No-op & draft reads                                    |         7 |   **1.67×** | **1.58×** |    **1.49×** |  **1.66×** |
| Objects & wide records                                 |        16 |       0.82× | **1.99×** |    **1.17×** |  **2.27×** |
| Arrays (primitives & in-place edits)                   |        28 |       0.79× | **1.83×** |    **1.11×** |  **1.42×** |
| Arrays inserting fresh nested objects (`concat`, etc.) |         6 |       0.24× |     0.31× |        0.30× |      0.90× |
| `Map` operations                                       |         7 |       0.80× |     0.96× |        0.82× |  **1.63×** |
| `Set` operations                                       |         5 |       0.55× |     0.82× |    **1.39×** |  **1.95×** |

## Selected scenario medians (µs, lower is better)

Each cell shows `scow / Mutative / Immer` in microseconds:

| Scenario                        |               V8 Unfrozen |                 V8 Frozen |                JSC Unfrozen |                JSC Frozen |
| ------------------------------- | ------------------------: | ------------------------: | --------------------------: | ------------------------: |
| `noop-empty`                    |       **0.2** / 0.3 / 0.3 |       **0.2** / 0.3 / 0.3 |         **0.2** / 0.4 / 0.3 |       0.5 / 0.5 / **0.4** |
| `read-index`                    |    **38.0** / 58.8 / 88.7 |    **39.7** / 55.9 / 94.5 |      **42.6** / 60.3 / 83.3 |    **46.1** / 66.4 / 90.0 |
| `read-forEach`                  |    **24.7** / 42.0 / 50.7 |    **25.4** / 40.8 / 53.8 |      **43.5** / 60.6 / 58.8 |    **43.8** / 65.7 / 67.5 |
| `small-object-update`           |   1.1 / **0.8** / **0.8** |       1.8 / **1.0** / 1.3 | **0.8** / **0.8** / **0.8** |       **0.9** / 1.2 / 1.3 |
| `object-update`                 |     **8.3** / 15.6 / 14.3 |     **8.8** / 19.5 / 14.7 |         1.7 / **1.6** / 2.0 |       **1.8** / 4.2 / 2.5 |
| `object-update-10pct`           |    24.5 / **10.2** / 12.4 |    20.5 / **15.4** / 16.6 |        13.6 / **8.5** / 9.6 |    14.2 / 13.6 / **13.1** |
| `update-largeObject1` (1k keys) |   **62.1** / 71.9 / 236.7 |  **78.1** / 187.6 / 252.2 |      40.0 / 56.6 / **37.2** |   52.4 / 159.1 / **50.8** |
| `update-largeObject2` (3k keys) | **416.4** / 463.5 / 628.4 | **460.8** / 803.2 / 708.2 |   132.6 / 210.2 / **128.1** | 171.8 / 501.9 / **158.4** |
| `push-and-insert`               |   78.4 / **73.9** / 229.4 |  **84.3** / 204.2 / 240.2 |      43.2 / 60.4 / **39.4** |   **71.7** / 233.9 / 85.7 |
| `rtkq-sequence` (200 steps)     |    2386 / **1166** / 1185 |    2406 / 6764 / **1539** |         972 / **600** / 611 |      950 / 4539 / **869** |
| `array-shift-nested`            |      1.4 / **1.0** / 61.1 |      **2.5** / 3.4 / 61.6 |        1.4 / **1.2** / 80.5 |   **13.4** / 18.5 / 116.2 |
| `array-splice-remove-nested`    |      1.4 / **1.0** / 34.1 |      **2.2** / 3.5 / 33.6 |        1.6 / **1.4** / 42.7 |    **14.2** / 19.1 / 73.2 |
| `array-push-nested`             |      12.4 / 4.8 / **4.0** |      10.1 / 4.2 / **2.3** |         5.3 / **2.5** / 2.8 |    19.7 / **17.8** / 26.5 |
| `concat` (100 new objects)      |  60.6 / **1.1** / **1.1** |    130.5 / 31.5 / **5.9** |        39.4 / 1.2 / **1.0** |    61.1 / 36.1 / **26.2** |
| `map-update`                    |       **4.2** / 4.4 / 5.0 |       **5.0** / 7.2 / 6.8 |     4.1 / **2.8** / **2.8** |      **3.9** / 10.3 / 4.4 |
| `map-update-10pct`              |    22.4 / **10.6** / 12.5 |    30.6 / **14.4** / 16.5 |        18.2 / 9.9 / **9.3** |    17.5 / 14.4 / **13.5** |
| `map-delete`                    |       **3.6** / 4.0 / 4.4 |       **3.4** / 6.2 / 5.3 |         2.2 / 2.2 / **1.9** |       **2.1** / 6.7 / 2.9 |
| `set-read`                      |       **0.5** / 0.9 / 0.9 |       **0.6** / 0.9 / 0.9 |     **0.7** / 1.3 / **0.7** |       **0.7** / 1.2 / 0.8 |
| `set-add`                       |       2.8 / **1.1** / 5.8 |       2.6 / **1.7** / 7.9 |         **2.2** / 3.6 / 8.0 |       **2.0** / 5.3 / 8.9 |
| `set-delete`                    |       2.9 / **1.0** / 6.0 |       2.6 / **1.7** / 7.7 |         **2.4** / 3.2 / 8.0 |       **2.3** / 5.0 / 9.3 |
| `set-update`                    |      9.5 / **4.5** / 38.6 |      7.6 / **7.2** / 45.1 |        **3.6** / 8.2 / 54.2 |     **3.6** / 11.3 / 61.9 |
| `set-update-10pct`              |     19.4 / **8.6** / 43.2 |    21.7 / **12.2** / 50.4 |      20.2 / **11.1** / 48.9 |    20.1 / **17.3** / 61.6 |

## Where `scow` is slower — and why

Every major loss against Mutative or Immer maps directly to an explicit security or immutability guarantee in [Security Model](/reference/security). None of these gaps are accidental — we refuse to weaken those invariants for synthetic wins:

### 1. Inserting batches of brand-new unowned objects (`concat`, `array-*-nested`)

- **Measured gap:** `concat` is `60.6 µs` vs `1.1 µs` on V8 unfrozen (`39.4 µs` vs `1.2 µs` on JSC); `array-push-nested` / `array-unshift-nested` / `array-splice-insert-nested` / `array-fill-nested` are `2.1×–2.9×` slower.
- **Why:** When a recipe assigns an external array of 100 fresh objects (`draft.largeArray = action.payload.concat(...)`), Mutative and Immer adopt those external object references **in O(1)** without inspecting or copying them. If the caller later mutates `action.payload[0].value = 999`, it silently corrupts the published state, and getters, reserved keys (`__proto__`), cycles, or custom prototypes pass straight into state.
- **`scow`'s guarantee:** `Store.import` admits every unowned object via descriptor-only inspection (`Object.getOwnPropertyDescriptor`, never invoking getters), checks reserved keys and prototypes, detects cycles/DAG amplification, copies into null-prototype containers, and registers private `WeakMap` ownership. That cost is inherently O(newly admitted objects) rather than O(1).

### 2. Growing dynamic records & multi-field object copies on V8 unfrozen (`rtkq-sequence`, `object-update-10pct`)

- **Measured gap:** `rtkq-sequence` is `2,386 µs` vs `1,166 µs` on V8 unfrozen (`972 µs` vs `600 µs` on JSC); `object-update-10pct` is `24.5 µs` vs `10.2 µs` on V8 unfrozen.
- **Why:** Mutative shallow-copies plain objects with `{ ...obj }`, which hits V8's fast `CloneObjectIC` while keeping `Object.prototype` inheritance. `scow` guarantees **null-prototype records** (`Object.getPrototypeOf(rec) === null`) to prevent inherited prototype lookups and setter dispatch — requiring `Object.setPrototypeOf(..., null)` or copying into a null-prototype target, which is ~2–3× slower than `{ ...obj }` on unfrozen V8.
- **Tradeoff in frozen mode:** When `autoFreeze: true`, `scow` flips this completely against Mutative (**2.8× faster** on V8 `rtkq-sequence`: `2,406 µs` vs `6,764 µs`; **4.8× faster** on JSC: `950 µs` vs `4,539 µs`), because `scow` tracks ownership in `#meta` and never re-walks already-owned subtrees to freeze them.

### 3. Dense 10% edits on small `Map` / `Set` (`map-update-10pct`, `set-update-10pct`, V8 `set-add` / `set-delete`)

- **Measured gap:** `map-update-10pct` is `22.4 µs` vs `10.6 µs` on V8 unfrozen; `set-add` / `set-delete` are `2.8–2.9 µs` vs `1.0–1.1 µs` on V8 unfrozen (while **`scow` wins** `set-add`, `set-delete`, and `set-update` on JSC by `1.4×–3.1×`!).
- **Why:** Mutative stores and returns a **raw native `Map` or `Set`**, whose internal slots remain mutable even if `Object.freeze` is called (`Map.prototype.set.call(state.map, ...)` still mutates it). `scow` never leaks raw collection slots: every published `Map`/`Set` is a read-only facade (`MapView`/`SetView`) backed by private storage (persistent CHAMP trie, or a private native `Set` cloned via `Set.prototype.difference` up to 256 items on V8), with per-member draft tracking and aggregate metadata updates.

### 4. Sub-2 µs single-field unfrozen edits (`small-object-update`, `update`)

- **Measured gap:** `small-object-update` is `1.1 µs` vs `0.8 µs` on V8 unfrozen (`0.8 µs` tie on JSC).
- **Why:** Every `scow` transaction uses `Proxy.revocable` (and revokes all proxies in `finally`), maintains exact subtree metadata (`nodes`, `depth`, `units`, `arity`) to enforce resource limits, and registers owned containers in a private `WeakMap` instead of tagging objects with a public symbol property. Those ~0.3 µs of safety bookkeeping are visible on 1 µs micro-edits and negligible on larger application states.

## Where `scow` wins

- **Frozen snapshots (`autoFreeze: true`):** Wins **65/85** vs Mutative and **68/85** vs Immer on V8; **76/85** vs both on JSC. Owned subtrees are never re-walked or re-frozen.
- **Wide records (1,000–3,000 keys):** Wins `update-largeObject1` and `update-largeObject2` against Mutative on both V8 and JSC (both frozen and unfrozen) via V8's 200-key dictionary-mode crossover (`3.2×` faster than frozen Mutative on `update-largeObject1` and `push-and-insert`).
- **Draft reads & no-ops:** **1.5×–1.7× faster** than Mutative and **1.8×–2.3× faster** than Immer due to lazy proxy creation and direct scalar reads.
- **Array structural edits vs Immer:** **30×–60× faster** than Immer on `array-shift-nested` and `array-splice-remove-nested`.
- **Retained memory on JSC:** Lowest retained heap across 32-version histories in both unfrozen (**15.99 MiB**) and frozen (**19.96 MiB**) modes.
