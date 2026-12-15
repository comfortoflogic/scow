import { test } from 'vite-plus/test';
import assert from 'node:assert/strict';
import { createCow, snapshot, produce, produceWithPatches, applyPatches } from '../dist/index.mjs';

function roundTrip(base, change) {
  assert.deepEqual(applyPatches(base, change.patches), change.state);
  assert.deepEqual(applyPatches(change.state, change.inversePatches), base);
}

test('shift carries held rows through moves and keeps a removed row detached', () => {
  const base = snapshot({ rows: Array.from({ length: 7 }, (_, n) => ({ n })), saved: null });
  let removed, held;
  const change = produceWithPatches(base, (draft) => {
    held = draft.rows[5];
    const first = draft.rows[0];
    removed = draft.rows.shift();
    assert.equal(first, removed);
    assert.equal(held, draft.rows[4]);
    removed.n = 100;
    held.n = 50;
    draft.rows.shift();
    assert.equal(held, draft.rows[3]);
    draft.saved = removed;
  });
  assert.equal(change.state.saved.n, 100);
  assert.equal(change.state.rows[3].n, 50);
  assert.equal(change.state.rows[2], base.rows[4]);
  assert.equal(base.rows[0].n, 0);
  assert.throws(() => held.n, TypeError);
  assert.throws(() => removed.n, TypeError);
  roundTrip(base, change);
});

test('direct shift verifies mixed edits, repeated values and independently edited aliases', () => {
  const shared = { n: 1 };
  const base = snapshot([shared, shared, { n: 2 }]);
  const change = produceWithPatches(base, (draft) => {
    draft.shift();
  });
  // The canonical diff preserves the equal first slot, including its patch index.
  assert.equal(change.patches[0].index, 1);
  assert.equal(change.inversePatches[0].index, 1);
  roundTrip(base, change);
  const mixed = produceWithPatches(base, (draft) => {
    draft[1].n = 8;
    const first = draft.shift();
    first.n = 9;
    assert.equal(draft[0].n, 8);
    draft[1] = draft[0];
    draft.shift();
  });
  assert.equal(mixed.state[0].n, 8);
  roundTrip(base, mixed);
});

test('consecutive shifts at a nested path emit one reversible splice in each direction', () => {
  const base = snapshot({ rows: [{ n: 1 }, { n: 2 }, { n: 3 }], stable: {} });
  const change = produceWithPatches(base, (draft) => {
    draft.rows.shift();
    draft.rows.shift();
  });
  assert.deepEqual(change.patches, [{ op: 'splice', path: ['rows'], index: 0, deleteCount: 2, items: [] }]);
  assert.deepEqual(change.inversePatches, [{ op: 'splice', path: ['rows'], index: 0, deleteCount: 0, items: base.rows.slice(0, 2) }]);
  assert.equal(change.state.rows[0], base.rows[2]);
  assert.equal(change.state.stable, base.stable);
  roundTrip(base, change);
});

test('shift uses its actual receiver and preserves temporary holes', () => {
  const base = snapshot([0, 1, 2, 3]);
  let method, revoked;
  const change = produceWithPatches(base, (draft) => {
    revoked = draft;
    method = draft.shift;
    const plain = [9, 8];
    assert.equal(method.call(plain), 9);
    assert.deepEqual(plain, [8]);
    delete draft[1];
    assert.equal(method.call(draft), 0);
    assert.equal(0 in draft, false);
    draft[0] = 4;
    assert.equal(method.call(draft), 4);
  });
  assert.deepEqual(change.state, [2, 3]);
  assert.throws(() => method.call(revoked), TypeError);
  roundTrip(base, change);
});

test('shift charges for moved slots, observes cancellation and revokes held children on abort', () => {
  const cow = createCow({ maxOperations: 200 });
  let base = cow.snapshot([]);
  // Grow the base across several legal operations so the bulk shift can
  // exhaust the remaining work after other draft reads in the same recipe.
  for (let i = 0; i < 50; i++)
    base = cow.produce(base, (d) => {
      d.push(i);
    });
  assert.throws(
    () =>
      cow.produce(base, (d) => {
        for (let i = 0; i < 155; i++) void d.length;
        try {
          d.shift();
        } catch {}
      }),
    (e) => e.code === 'LIMIT',
  );
  assert.equal(base[0], 0);
  const root = snapshot([{ n: 1 }, { n: 2 }]);
  const controller = new AbortController();
  let child;
  assert.throws(
    () =>
      produce(
        root,
        (d) => {
          child = d[1];
          controller.abort();
          d.shift();
        },
        { signal: controller.signal },
      ),
    (e) => e.code === 'CANCELLED',
  );
  assert.throws(() => child.n, TypeError);
});

test('one shift preserves exact subtree sizes when the output is reused', () => {
  const row = { v: 'xx' };
  const cow = createCow({ maxDepth: 3, maxNodes: 7, maxStringUnits: 6 });
  const base = cow.snapshot([row, row]);
  const next = cow.produce(base, (d) => {
    d.shift();
  });
  assert.equal(next[0], base[1]);
  // Each occurrence of next contributes three nodes and three string units.
  assert.equal(cow.snapshot([next, next])[1], next);
  assert.throws(() => cow.snapshot([next, next, null]), { code: 'LIMIT' });
  assert.throws(() => cow.snapshot([next, 'xxxx']), { code: 'LIMIT' });

  const byDepth = createCow({ maxDepth: 4 });
  for (const [input, depth] of [
    [[[[0]], 1], 1], // Removing the only deepest row lowers the height.
    [[[[0]], 1, [[2]]], 3], // A later survivor still reaches the original height.
    [[[1]], 1], // The empty output has height one.
  ]) {
    let shifted = byDepth.produce(byDepth.snapshot(input), (d) => {
      d.shift();
    });
    for (let height = depth; height < 4; height++) shifted = byDepth.snapshot([shifted]);
    assert.throws(() => byDepth.snapshot([shifted]), { code: 'LIMIT' });
  }
});

test('one shift with a later child edit or signed-zero write replays in both directions', () => {
  const shared = { n: 1 };
  const base = snapshot([null, shared, shared, 0]);
  const change = produceWithPatches(base, (d) => {
    d.shift();
    d[1].n = 2; // A cached child can change while its private array slot still points at the base.
    d[2] = -0;
  });
  assert.equal(change.state[0], base[1]);
  assert.equal(change.state[1].n, 2);
  assert.ok(Object.is(change.state[2], -0));
  assert.equal(base[2].n, 1);
  roundTrip(base, change);
});

test('writes before and after a shift preserve the stored size and both patch directions', () => {
  const cow = createCow({ maxStringUnits: 5 });
  const base = cow.snapshot(['a', 'b', 'c']);
  const recipes = [
    (d) => {
      d[2] = 'long';
      d.shift();
    },
    (d) => {
      d.shift();
      d[1] = 'long';
    },
    (d) => {
      d.shift();
      delete d[1];
      d[1] = 'long';
    },
    (d) => {
      d.shift();
      d.length = 1;
      d.push('long');
    },
  ];
  for (const recipe of recipes) {
    const change = cow.produceWithPatches(base, recipe);
    assert.deepEqual(change.state, ['b', 'long']);
    assert.deepEqual(cow.applyPatches(base, change.patches), change.state);
    assert.deepEqual(cow.applyPatches(change.state, change.inversePatches), base);
    // Admission of a parent consults the cached total of the child. Counting
    // the old suffix would incorrectly allow the sixth string unit here.
    assert.throws(() => cow.snapshot([change.state, 'x']), { code: 'LIMIT' });
  }
});
