# Resource Limits & Cancellation

Every `scow` engine enforces structural and logical work limits to defend against runaway or oversized data, and supports cooperative cancellation via standard `AbortController` signals.

## Default resource limits

| Limit                |      Default | Description                                            |
| -------------------- | -----------: | ------------------------------------------------------ |
| `maxNodes`           |  `1,000,000` | Maximum values, counting repeated DAG occurrences      |
| `maxDepth`           |        `128` | Maximum container nesting depth (hard-capped at `256`) |
| `maxObjectKeys`      |    `100,000` | Maximum own keys per record                            |
| `maxArrayLength`     |    `100,000` | Maximum array length                                   |
| `maxStringLength`    |  `1,000,000` | Maximum UTF-16 units per string or property key        |
| `maxStringUnits`     | `16,000,000` | Maximum total UTF-16 units across keys and strings     |
| `maxOperations`      | `10,000,000` | Logical work budget per call                           |
| `maxAllocationSlots` |    Unlimited | Optional cumulative cap on engine allocations per call |
| `maxPatches`         |     `50,000` | Maximum patches per batch / direction                  |

## Configuring an isolated engine

Use `createCow(overrides)` to create an independent engine with isolated ownership metadata and stricter bounds:

```ts
import { CowError, createCow } from '@comfortoflogic/scow';

const bounded = createCow({
  maxDepth: 16,
  maxArrayLength: 1_000,
  maxAllocationSlots: 50_000,
});

const state = bounded.snapshot({ items: [1, 2, 3] });

try {
  bounded.produce(state, (draft) => {
    draft.items.length = 2_000;
  });
} catch (err) {
  if (err instanceof CowError && err.code === 'LIMIT') {
    // Original snapshot is untouched and all drafts are revoked
  }
}
```

`maxAllocationSlots` counts copies, patch paths, page storage, and bookkeeping cumulatively across one public call — discarding or reverting a copy does not refund spent slots.

## Cooperative cancellation (`signal`)

Pass `{ signal: controller.signal }` (or any `{ aborted: boolean }` object in bare JS realms without `AbortController`) to `snapshot`, `produce`, `produceWithPatches`, `applyPatches`, `reconcile`, `diff`, `replaceRoot`, or `create`:

```ts
const controller = new AbortController();

try {
  bounded.produce(
    state,
    (draft) => {
      draft.items[0] = 99;
      controller.abort();
    },
    { signal: controller.signal },
  );
} catch (err) {
  if (err instanceof CowError && err.code === 'CANCELLED') {
    // All edits were discarded and every created draft proxy was revoked
  }
}
```

An already-aborted signal stops the call before inspecting input or invoking callbacks. Exhausted `LIMIT` errors take precedence if a callback subsequently aborts or throws.
