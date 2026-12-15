import { test } from 'vite-plus/test';
import assert from 'node:assert/strict';
import { createCow } from '../dist/index.mjs';

// The oracle stores ordered pairs and scalar tuples. It shares no objects,
// Map/Set operations, patch code or draft bookkeeping with the engine.
const initial = () => ({
  rows: Array.from({ length: 64 }, (_, k) => [k, k]),
  members: [
    [0, 0],
    [1, 0],
    [2, 0],
  ],
});
const input = (m) => ({
  rows: new Map(m.rows.map(([k, n]) => [k, { n }])),
  members: new Set(m.members.map(([id, n]) => ({ id, n }))),
  stable: { n: 1 },
});
const observe = (s) => ({
  rows: [...s.rows].map(([k, v]) => [k, v.n]),
  members: [...s.members].map(({ id, n }) => [id, n]),
});
function modelStep(old, op, k) {
  const m = structuredClone(old);
  const i = m.rows.findIndex(([key]) => key === k);
  const j = m.members.findIndex(([id]) => id === k % 5);
  switch (op) {
    case 0:
      for (const pair of m.rows) pair[1]++;
      break;
    case 1:
      if (i !== -1) m.rows[i][1]++;
      else m.rows.push([k, 0]);
      break;
    case 2:
      if (i !== -1) m.rows.splice(i, 1);
      m.rows.push([k, -1]);
      break;
    case 3:
      if (j === -1) m.members.push([k % 5, 1]);
      else m.members[j][1]++;
      break;
    case 4:
      if (j !== -1) m.members.splice(j, 1);
      m.members.push([k % 5, -1]);
      break;
  }
  return m;
}
function edit(d, op, k) {
  switch (op) {
    case 0:
      for (const row of d.rows.values()) row.n++;
      break;
    case 1:
      if (d.rows.has(k)) d.rows.get(k).n++;
      else d.rows.set(k, { n: 0 });
      break;
    case 2:
      d.rows.delete(k);
      d.rows.set(k, { n: -1 });
      break;
    case 3:
    case 4: {
      const current = [...d.members].find((v) => v.id === k % 5);
      if (op === 3 && current) current.n++;
      else {
        if (current) d.members.delete(current);
        d.members.add({ id: k % 5, n: op === 3 ? 1 : -1 });
      }
      break;
    }
  }
}

test('retained Map and Set branches follow the ordered model across edits, cancellation, replay and undo', () => {
  for (const seed of [13, 71, 107]) {
    const cow = createCow();
    const m = initial();
    const first = cow.create(input(m), () => {});
    const versions = [];
    function retain(state, model) {
      // Capture references when a version is published. A later branch may
      // reuse a storage slot, but every published reference must still work.
      const saved = { state, model, rows: [...state.rows.values()], members: [...state.members] };
      versions.push(saved);
      return saved;
    }
    const root = retain(first, m);
    const heads = [root, root];
    let random = seed;
    for (let step = 0; step < 32; step++) {
      random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
      const branch = step % 2,
        base = heads[branch];
      const key = (random >>> 8) % 70,
        op = step < 2 ? 0 : step < 7 ? step % 5 : random % 5;
      const expected = modelStep(base.model, op, key);
      const change = cow.produceWithPatches(base.state, (d) => edit(d, op, key));
      const tag = 'seed ' + seed + ', step ' + step;
      assert.deepEqual(observe(change.state), expected, tag);
      assert.equal(change.state.stable, first.stable, tag);
      if (op < 3) assert.equal(change.state.members, base.state.members, tag);
      else assert.equal(change.state.rows, base.state.rows, tag);
      if (op === 1 || op === 2) {
        for (const [k, row] of base.state.rows) if (k !== key) assert.equal(change.state.rows.get(k), row, tag);
      }
      if (op === 3 || op === 4) {
        for (const member of base.state.members) if (member.id !== key % 5) assert.ok(change.state.members.has(member), tag);
      }
      heads[branch] = retain(change.state, expected);

      // Abort a real edit on this branch before replaying its last successful
      // transaction on an independently admitted base. The other branch lives on.
      if (step % 8 === 2 || step % 8 === 7) {
        const c = new AbortController();
        let captured;
        assert.throws(
          () =>
            cow.produce(
              change.state,
              (d) => {
                captured = d.rows;
                edit(d, 1, key);
                c.abort();
              },
              { signal: c.signal },
            ),
          { code: 'CANCELLED' },
        );
        assert.throws(() => captured.size, TypeError);
      }
      const recipient = cow.create(input(base.model), () => {});
      const replay = cow.applyPatches(recipient, structuredClone(change.patches));
      assert.deepEqual(observe(replay), expected, tag);
      assert.deepEqual(observe(cow.applyPatches(replay, structuredClone(change.inversePatches))), base.model, tag);

      for (const v of versions) {
        assert.deepEqual(observe(v.state), v.model, tag);
        let i = 0;
        for (const row of v.state.rows.values()) assert.equal(row, v.rows[i++], tag);
        i = 0;
        for (const member of v.state.members) assert.equal(member, v.members[i++], tag);
      }
    }
  }
});

test('record reads follow pending assignments and moved drafts and isolate detached children', () => {
  const cow = createCow();
  const base = cow.snapshot({ a: { n: 1 }, b: { n: 2 }, c: 0, e: 0, f: 0 });
  let old;
  const next = cow.produce(base, (d) => {
    old = d.a;
    assert.equal(d.a, old);
    assert.equal(Object.getOwnPropertyDescriptor(d, 'a').value, old);
    d.c = 1;
    d.e = 2;
    assert.equal(d.c + d.e, 3);
    const moved = d.b;
    d.a = moved;
    delete d.b;
    moved.n = 9;
    old.n = 99;
    assert.equal(d.a, moved);
    assert.equal(d.b, undefined);
  });
  assert.equal(next.a.n, 9);
  assert.equal(base.a.n, 1);
  assert.equal(base.b.n, 2);
  assert.throws(() => old.n, TypeError);
});
