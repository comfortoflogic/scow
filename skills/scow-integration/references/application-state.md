# Publish a refresh while users can edit the screen

A response can arrive after a local edit or after a newer request. scow supplies immutable values and reference comparisons. The application decides which response may replace its displayed state. In this example a refresh may publish only while it is the latest request and its starting root is still current. A product that merges concurrent edits needs its own merge rule.

```js
import { snapshot, produce, reconcile } from '@comfortoflogic/scow';

let current = snapshot({ rows: [{ id: 'a', title: 'Inbox' }] });
let request = 0;

async function refresh(load) {
  const started = current;
  const ticket = ++request;
  const incoming = await load();
  if (ticket !== request || started !== current) return 'stale';

  // Validation and matching complete before the application publishes the result.
  const next = reconcile(started, incoming, { arrayKeys: [{ path: ['rows'], field: 'id' }] });
  if (next === started) return 'unchanged';
  current = next;
  return 'published';
}

const originalRow = current.rows[0];
const first = refresh(async () => ({ rows: [] }));
const latest = refresh(async () => ({ rows: [{ id: 'b', title: 'Later' }, { ...originalRow }] }));
console.assert((await first) === 'stale' && (await latest) === 'published');
console.assert(current.rows[1] === originalRow);

const inFlight = refresh(async () => ({ rows: [] }));
current = produce(current, (d) => {
  d.rows[1].title = 'Archive';
});
console.assert((await inFlight) === 'stale' && current.rows[1].title === 'Archive');
console.assert((await refresh(async () => structuredClone(current))) === 'unchanged');
```

Connect the assignment to the application's existing store notification. Notify subscribers once after a successful change. Components selecting a single row can compare that row by reference even when its array position changes. If a loader rejects, or an optional schema rejects the candidate, the assignment never runs. Handle the failure at the request boundary and keep displaying the last accepted root.

For an incoming patch stream, compare its base revision with the application's current revision before replay. A path such as `['rows', 1, 'title']` addresses the row currently at index 1. A previously valid index can now belong to another entity. Use the application's conflict or resynchronization policy on a mismatch. Apply a matching batch atomically, then advance the revision only after successful replay. Use the [replay guide](replay.md) for authorization, undo and cancellation.
