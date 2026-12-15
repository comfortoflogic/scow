import { test } from 'vite-plus/test';
import assert from 'node:assert/strict';
import { createCow, snapshot, diff, reconcile, produce, produceWithPatches, applyPatches } from '../dist/index.mjs';

test('diff emits frozen, replayable forward operations between owned roots', () => {
  const cases = [
    [{ a: 1 }, [1, 2]],
    [[1], { a: 1 }],
    [
      { x: undefined, y: -0 },
      { y: 0, x: undefined },
    ],
    [
      [1, 2, 3],
      [2, 3],
    ],
    [{ a: [{ b: 4 }] }, { a: [{ b: 5 }] }],
  ];
  for (const [a, b] of cases) {
    const old = snapshot(a),
      next = snapshot(b);
    const ops = diff(old, next);
    assert.ok(Object.isFrozen(ops));
    assert.deepEqual(applyPatches(old, ops), next);
    assert.deepEqual(applyPatches(next, diff(next, old)), old);
    assert.deepEqual(diff(old, old), []);
  }
  const own = snapshot({});
  assert.throws(() => diff(own, {}), { code: 'OWNERSHIP' });
  assert.throws(() => diff(createCow().snapshot({}), own), { code: 'OWNERSHIP' });
  assert.throws(() => diff(own, own, { signal: { aborted: true } }), { code: 'CANCELLED' });
});

test('reconcile recovers old branches and preserves signed zero, key order and detachment', () => {
  const base = snapshot({ row: { score: 0, meta: { ok: true } }, other: [1] });
  const raw = structuredClone(base);
  assert.equal(reconcile(base, raw), base);
  raw.row.score = -0;
  const state = reconcile(base, raw);
  assert.notEqual(state, base);
  assert.ok(Object.is(state.row.score, -0));
  assert.equal(state.row.meta, base.row.meta);
  assert.equal(state.other, base.other);
  raw.row.meta.ok = false;
  assert.equal(state.row.meta.ok, true);
  const reordered = reconcile(base, { other: [1], row: structuredClone(base.row) });
  assert.deepEqual(Object.keys(reordered), ['other', 'row']);
  assert.equal(reordered.row, base.row);
  assert.equal(reordered.other, base.other);
});

test('reconciliation preserves all incoming aliases and distinct objects, including across branches', () => {
  for (let oldMask = 0; oldMask < 27; oldMask++)
    for (let nextMask = 0; nextMask < 27; nextMask++) {
      function graph(mask) {
        const pool = [{ v: 1 }, { v: 1 }, { v: 1 }];
        return { x: pool[mask % 3], y: [pool[Math.floor(mask / 3) % 3]], z: pool[Math.floor(mask / 9)] };
      }
      const base = snapshot(graph(oldMask)),
        raw = graph(nextMask);
      const state = reconcile(base, raw);
      const input = [raw.x, raw.y[0], raw.z],
        out = [state.x, state.y[0], state.z];
      for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) assert.equal(out[a] === out[b], input[a] === input[b]);
    }
});

test('reconcile enforces admission, limits and optional schema even when the previous root wins', () => {
  const base = snapshot({ x: 1 });
  const schema = (validate) => ({ '~standard': { version: 1, vendor: 'test', validate } });
  let calls = 0;
  assert.equal(
    reconcile(
      base,
      { x: 1 },
      {
        schema: schema((value) => {
          calls++;
          assert.equal(value, base);
          return { value };
        }),
      },
    ),
    base,
  );
  assert.equal(calls, 1);
  assert.throws(() => reconcile(base, { x: 1 }, { schema: schema(() => ({ value: { x: 2 } })) }), { code: 'SCHEMA' });
  assert.throws(
    () =>
      reconcile(base, {
        get x() {
          return assert.fail('getter executed');
        },
      }),
    { code: 'TYPE' },
  );
  assert.throws(() => reconcile(base, { x: 2 }, { signal: { aborted: true } }), { code: 'CANCELLED' });
  assert.throws(() => reconcile({}, base), { code: 'OWNERSHIP' });
  const cow = createCow({ maxOperations: 10 });
  assert.throws(() => cow.reconcile(cow.snapshot({}), Array(30).fill(0)), { code: 'LIMIT' });
});

test('buffered draft assignments survive reflection, overflow, removal, shift and reattachment', () => {
  const base = snapshot({ rows: [{ v: 1 }, { v: 2 }, { v: 3 }], flag: false });
  const change = produceWithPatches(base, (d) => {
    const a = d.rows[0],
      b = d.rows[1],
      c = d.rows[2];
    a.v = -1;
    b.v = -2;
    assert.equal(Object.getOwnPropertyDescriptor(b, 'v').value, -2);
    assert.equal(d.rows.shift(), a);
    d.rows.length = 1;
    c.v = 7;
    d.flag = true;
    delete d.flag;
    d.rows.push(c);
  });
  assert.deepEqual(
    change.state.rows.map((x) => x.v),
    [-2, 7],
  );
  assert.deepEqual(applyPatches(change.state, change.inversePatches), base);
  assert.equal(
    produceWithPatches(base, (d) => {
      d.rows[2].v++;
      d.rows[2].v--;
    }).state,
    base,
  );
});

test('unkeyed sequence matching recovers relocated and duplicate rows by verified content', () => {
  const base = snapshot([{ name: 'same' }, { name: 'moved', meta: [1, 2] }, { name: 'same' }]);
  const raw = [{ name: 'new' }, structuredClone(base[1]), { name: 'same' }, { name: 'same' }];
  const state = reconcile(base, raw);
  assert.deepEqual(state, snapshot(raw));
  assert.equal(state[1], base[1]);
  assert.ok([base[0], base[2]].includes(state[2]));
  assert.ok([base[0], base[2]].includes(state[3]));
  assert.notEqual(state[2], state[3]);
  const reversed = reconcile(base, [structuredClone(base[1]), structuredClone(base[0])]);
  assert.equal(reversed[0], base[1]);
  assert.ok([base[0], base[2]].includes(reversed[1]));
});

test('one-field publication keeps exact subtree sizes, depth and string totals across versions', () => {
  const cow = createCow({ maxDepth: 4, maxNodes: 10, maxStringUnits: 11 });
  const a = cow.snapshot({ x: { y: { z: 'foo' }, w: {} }, b: 0 });
  const b = cow.produce(a, (d) => {
    d.x.y = '123';
  });
  const c = cow.produce(b, (d) => {
    d.b = '12';
  });
  assert.throws(
    () =>
      cow.produce(c, (d) => {
        d.x.w = 'abcd';
      }),
    { code: 'LIMIT' },
  );
  assert.deepEqual(cow.snapshot({ q: { r: b.x } }).q.r, b.x);
  const scalar = cow.produce(c, (d) => {
    d.x = 0;
  });
  assert.equal(cow.snapshot({ p: { q: { r: scalar } } }).p.q.r, scalar);
});

test('one string edit counts UTF-16 units on its edited path across versions', () => {
  const cow = createCow({ maxStringUnits: 8, autoFreeze: true });
  const row = { n: 'a' };
  const base = cow.snapshot({ x: [row, row], b: 'z' }); // 7 units including keys and both occurrences.
  const replace = (state, text) =>
    cow.produce(state, (d) => {
      d.x[0].n = text;
    });
  const full = replace(base, '🍐');
  assert.equal(full.x[1], base.x[0]);
  assert.equal(full.x[0].n, '🍐');
  assert.ok(Object.isFrozen(full.x[0]) && Object.isFrozen(full.x));
  assert.throws(() => replace(full, '🍐!'), { code: 'LIMIT' });
  const shorter = replace(full, '');
  const restored = replace(shorter, 'ab');
  assert.throws(() => replace(restored, 'abc'), { code: 'LIMIT' });
  assert.equal(replace(restored, 'ab'), restored);
  assert.equal(
    cow.produce(restored, (d) => {
      d.x[0].n = 'cd';
      d.x[0].n = 'ab';
    }),
    restored,
  );
});

test('single string writes have the same work boundaries as general finalization', () => {
  const outcomes = new Set();
  for (let maxOperations = 1; maxOperations <= 80; maxOperations++) {
    const cow = createCow({ maxOperations });
    let base;
    try {
      base = cow.snapshot({ a: ['x'] });
    } catch (error) {
      assert.equal(error.code, 'LIMIT');
      continue;
    }
    const run = (options) => {
      try {
        return cow.produce(
          base,
          (d) => {
            d.a[0] = 'longer';
          },
          options,
        ).a[0];
      } catch (error) {
        assert.equal(error.code, 'LIMIT');
        return error.code;
      }
    };
    const actual = run();
    assert.equal(actual, run({ signal: { aborted: false } }));
    outcomes.add(actual);
  }
  assert.deepEqual(outcomes, new Set(['LIMIT', 'longer']));
});

test('a string leaf plus a pending root edit preserves both writes', () => {
  const base = snapshot({ revision: 1, title: 'old', rows: [{ name: 'A' }] });
  for (const edit of [
    (d) => {
      d.revision++;
      d.rows[0].name = 'Amelia';
    },
    (d) => {
      d.rows[0].name = 'Amelia';
      d.title = 'new';
    },
  ]) {
    const next = produce(base, edit);
    assert.deepEqual(next, produce(base, edit, { signal: { aborted: false } }));
    assert.equal(next.rows[0].name, 'Amelia');
    assert.equal(base.rows[0].name, 'A');
  }
});

test('moving an exposed draft preserves its identity across the small-session lookup boundary', () => {
  for (const width of [5, 6, 7, 12]) {
    const base = snapshot({ rows: Array.from({ length: width }, (_, n) => ({ n })), selected: null });
    let captured;
    const result = produce(base, (d) => {
      captured = d.rows[0];
      d.selected = captured;
      // The cart-sized case fits in the revocation list. Larger cases promote
      // after the first alias was installed and must still resolve both edges.
      for (const row of d.rows) assert.equal(typeof row.n, 'number');
      assert.equal(d.selected, captured);
      assert.throws(
        () =>
          produce(base, (foreign) => {
            foreign.selected = captured;
          }),
        { code: 'DRAFT' },
      );
      d.selected.n = -1;
    });
    assert.equal(result.selected, result.rows[0]);
    assert.equal(result.selected.n, -1);
    assert.equal(result.rows.at(-1), base.rows.at(-1));
    assert.equal(base.rows[0].n, 0);
    assert.throws(() => captured.n, TypeError);
  }
});

test('a numeric update to both a row and its total preserves the exact string allowance', () => {
  const engine = createCow({ maxStringUnits: 21 });
  const base = engine.snapshot({ total: 1, rows: [{ n: 1, label: 'x' }], other: 3 });
  const next = engine.produce(base, (d) => {
    d.total++;
    d.rows[0].n++;
  });
  assert.equal(next.total, 2);
  assert.equal(next.rows[0].n, 2);
  assert.throws(
    () =>
      engine.produce(next, (d) => {
        d.rows[0].label += 'x';
      }),
    { code: 'LIMIT' },
  );
  assert.equal(next.rows[0].label, 'x');
});

test('a numeric field plus a changed child charges for every attached child of the parent', () => {
  const outcomes = new Set();
  for (let maxOperations = 1; maxOperations <= 120; maxOperations++) {
    const engine = createCow({ maxOperations });
    let base;
    try {
      base = engine.snapshot({ '': 1, line: { quantity: 1 }, spare: {}, other: {} });
    } catch (error) {
      assert.equal(error.code, 'LIMIT');
      continue;
    }
    const run = (options) => {
      try {
        return engine.produce(
          base,
          (d) => {
            void d.spare;
            void d.other;
            d.line.quantity++;
            d['']++;
          },
          options,
        ).line.quantity;
      } catch (error) {
        assert.equal(error.code, 'LIMIT');
        return error.code;
      }
    };
    const actual = run();
    outcomes.add(actual);
    // A signal selects the general record scan using the same operation limit.
    assert.equal(actual, run({ signal: { aborted: false } }));
  }
  assert.deepEqual(outcomes, new Set(['LIMIT', 2]));
});

test('one numeric path preserves aliases, signed zero, revocation and the original work limit', () => {
  const shared = { count: 0 };
  const input = { first: { row: shared }, other: shared };
  const base = snapshot(input, { autoFreeze: true });
  let captured;
  const next = produce(
    base,
    (d) => {
      captured = d.first.row;
      captured.count = -0;
    },
    { autoFreeze: true },
  );
  assert.ok(Object.is(next.first.row.count, -0));
  assert.ok(Object.is(base.first.row.count, 0));
  assert.equal(next.other, base.other);
  for (const record of [next, next.first, next.first.row]) {
    assert.ok(Object.isFrozen(record));
    assert.equal(Object.getPrototypeOf(record), null);
  }
  assert.throws(() => captured.count, TypeError);
  assert.equal(
    produce(base, (d) => {
      d.first.row.count++;
      d.first.row.count--;
    }),
    base,
  );

  // A signal selects the general finalizer with identical logical work charges.
  // Compare each limit at which this fixture can be admitted, including failures.
  const outcomes = new Set();
  for (let maxOperations = 1; maxOperations <= 80; maxOperations++) {
    const engine = createCow({ maxOperations });
    let start;
    try {
      start = engine.snapshot(input);
    } catch (error) {
      assert.equal(error.code, 'LIMIT');
      continue;
    }
    const run = (options) => {
      try {
        return engine.produce(
          start,
          (d) => {
            d.first.row.count++;
          },
          options,
        ).first.row.count;
      } catch (error) {
        assert.equal(error.code, 'LIMIT');
        return error.code;
      }
    };
    const actual = run();
    outcomes.add(actual);
    assert.equal(actual, run({ signal: { aborted: false } }));
  }
  assert.deepEqual(outcomes, new Set(['LIMIT', 1]));
});

test('numeric edits through dense arrays preserve aliases, reversions and work limits', () => {
  const row = { quantity: 0 };
  const input = { lines: [row, row], subtotal: 0, spare: {} };
  for (const revert of ['neither', 'root', 'leaf', 'both']) {
    let successes = 0,
      failures = 0;
    for (let maxOperations = 1; maxOperations <= 120; maxOperations++) {
      const cow = createCow({ maxOperations, autoFreeze: true });
      let base;
      try {
        base = cow.snapshot(input);
      } catch (error) {
        assert.equal(error.code, 'LIMIT');
        continue;
      }
      const edit = (d) => {
        void d.spare;
        void d.lines[0];
        d.lines[1].quantity = -0;
        d.subtotal = 1;
        if (revert === 'leaf' || revert === 'both') d.lines[1].quantity = 0;
        if (revert === 'root' || revert === 'both') d.subtotal = 0;
      };
      const run = (options) => {
        try {
          return cow.produce(base, edit, options);
        } catch (error) {
          assert.equal(error.code, 'LIMIT');
        }
      };
      const actual = run();
      assert.deepEqual(actual, run({ signal: { aborted: false } }));
      if (actual === undefined) {
        failures++;
        continue;
      }
      successes++;
      assert.equal(actual === base, revert === 'both');
      assert.equal(actual.lines === base.lines, revert === 'leaf' || revert === 'both');
      assert.equal(actual.lines[0], base.lines[0]);
      assert.ok(Array.isArray(actual.lines) && Object.isFrozen(actual.lines));
    }
    assert.ok(successes && failures);
  }
  const single = snapshot([0], { autoFreeze: true });
  const changed = produce(
    single,
    (d) => {
      d[0] = -0;
    },
    { autoFreeze: true },
  );
  assert.ok(Array.isArray(changed) && Object.isFrozen(changed) && Object.is(changed[0], -0));
});

test('single-field journal follows nested keys and numeric indices in both directions', () => {
  const base = snapshot({ wide: Array.from({ length: 300 }, (_, n) => ({ a: n, b: -n })) });
  const result = produceWithPatches(base, (d) => {
    d.wide[150].a = -0;
  });
  assert.deepEqual(result.patches, [{ op: 'set', path: ['wide', 150, 'a'], value: -0 }]);
  assert.deepEqual(result.inversePatches, [{ op: 'set', path: ['wide', 150, 'a'], value: 150 }]);
  assert.deepEqual(result.patches, diff(base, result.state));
  assert.deepEqual(result.inversePatches, diff(result.state, base));
});

test('the equal refresh check observes extra keys, descriptors and aliases under an owned edge', () => {
  const part = { x: 1 };
  const old = snapshot({ a: { part }, b: part });
  const result = reconcile(old, { a: old.a, b: { x: 1 } });
  assert.notEqual(result, old);
  assert.notEqual(result.a.part, result.b);
  const oldArray = snapshot([1, 2]);
  const extra = [1, 2];
  Object.defineProperty(extra, 'extra', { value: true });
  assert.throws(() => reconcile(oldArray, extra), { code: 'TYPE' });
  // eslint-disable-next-line no-sparse-arrays -- Admission must reject a missing index.
  assert.throws(() => reconcile(oldArray, [1, ,]), { code: 'TYPE' });
  const hidden = Object.defineProperty({}, 'x', { value: 1 });
  assert.throws(() => reconcile(snapshot({ x: 1 }), hidden), { code: 'TYPE' });
});

test('declared entity keys preserve metadata when a renamed row moves at an exact array path', () => {
  const base = snapshot({
    groups: [
      {
        rows: [
          { code: 'a', title: 'A', meta: { n: 1 } },
          { code: 'b', title: 'B', meta: { n: 2 } },
        ],
      },
    ],
  });
  const raw = structuredClone(base);
  raw.groups[0].rows.reverse();
  raw.groups[0].rows[0].title = 'changed';
  const state = reconcile(base, raw, { arrayKeys: [{ path: ['groups', 0, 'rows'], field: 'code' }] });
  assert.equal(state.groups[0].rows[0].meta, base.groups[0].rows[1].meta);
  assert.equal(state.groups[0].rows[1], base.groups[0].rows[0]);
});

test('missing and duplicate entity keys fall back to position on either side', () => {
  const row = (id, index) => ({ id, index, meta: { index } });
  const options = { arrayKeys: [{ path: [], field: 'id' }] };
  for (const [oldIds, newIds] of [
    [
      ['a', 'b', 'b'],
      ['b', 'a', 'x'],
    ],
    [
      ['a', 'b', 'c'],
      ['b', 'b', 'a'],
    ],
  ]) {
    const old = snapshot(oldIds.map(row));
    const input = newIds.map(row);
    const state = reconcile(old, input, options);
    assert.equal(state[0].meta, old[0].meta);
    assert.deepEqual(state, snapshot(input));
  }
  const old = snapshot([{ meta: { v: 1 } }, { id: 'a', meta: { v: 2 } }]);
  assert.equal(reconcile(old, [{ id: 'b', meta: { v: 1 } }, { meta: { v: 2 } }], options)[1].meta, old[1].meta);
  assert.throws(() => reconcile(old, old, { arrayKeys: [...options.arrayKeys, ...options.arrayKeys] }), { code: 'KEY' });
});

test('sequence fingerprint collisions never substitute unequal row contents', () => {
  const base = snapshot([{ v: '7fb0b3' }, { v: 'other' }]);
  const result = reconcile(base, [{ v: 'other' }, { v: 'yuupo0' }]);
  assert.equal(result[0], base[1]);
  assert.notEqual(result[1], base[0]);
  assert.equal(result[1].v, 'yuupo0');
});

test('exact subtree matching recovers branches moved between unrelated parent fields', () => {
  const base = snapshot({ start: { block: { label: 'before', meta: { marks: [1, 2] } } }, end: {} });
  const result = reconcile(base, { end: { renamed: { label: 'after', meta: { marks: [1, 2] } } }, start: {} });
  assert.equal(result.end.renamed.label, 'after');
  assert.equal(result.end.renamed.meta, base.start.block.meta);
  const exact = reconcile(base, { moved: structuredClone(base.start.block) });
  assert.equal(exact.moved, base.start.block);
});

test('sparse overflow keeps undefined, zero signs, descriptor reads and direct shifts consistent', () => {
  const base = snapshot([1, 2, 3, 4, 5]);
  const next = produceWithPatches(base, (d) => {
    d[1] = -0;
    d[3] = undefined;
    assert.ok(Object.is(d[1], -0));
    assert.equal(Object.getOwnPropertyDescriptor(d, '3').value, undefined);
    assert.deepEqual(Object.keys(d), ['0', '1', '2', '3', '4']);
    d.shift();
  });
  assert.deepEqual(next.state, [-0, 3, undefined, 5]);
  assert.deepEqual(applyPatches(next.state, next.inversePatches), base);
  assert.equal(
    produceWithPatches(base, (d) => {
      d[1] = 8;
      d[3] = 9;
      d[1] = 2;
      d[3] = 4;
    }).state,
    base,
  );
});

test('dirty child tracking skips detached edits and journals the sole surviving change', () => {
  const base = snapshot(Array.from({ length: 64 }, (_, value) => ({ value })));
  const changed = produceWithPatches(base, (rows) => {
    const held = rows.map((r) => r);
    for (const row of held) {
      const was = row.value;
      row.value = -2;
      row.value = was;
    }
    held[63].value = -1;
  });
  assert.deepEqual(changed.patches, [{ op: 'set', path: [63, 'value'], value: -1 }]);
  assert.equal(changed.state[57], base[57]);
});

test('direct keyed refresh validates the entire raw graph and preserves aliases between rows', () => {
  const keys = { arrayKeys: [{ path: [], field: 'id' }] };
  const shared = { value: 1 };
  const base = snapshot([
    { id: 1, meta: shared },
    { id: 2, meta: shared },
  ]);
  const input = [
    { id: 2, meta: { value: 1 } },
    { id: 1, meta: { value: 1 } },
  ];
  const output = reconcile(base, input, keys);
  assert.notEqual(output[0].meta, output[1].meta);
  const old = snapshot(input);
  const aliased = reconcile(
    old,
    [
      { id: 1, meta: shared },
      { id: 2, meta: shared },
    ],
    keys,
  );
  assert.equal(aliased[0].meta, aliased[1].meta);
  assert.throws(
    () =>
      reconcile(
        old,
        [
          {
            id: 2,
            meta: {
              get value() {
                return assert.fail();
              },
            },
          },
        ],
        keys,
      ),
    { code: 'TYPE' },
  );
  assert.throws(
    () =>
      reconcile(
        old,
        [
          {
            get id() {
              return assert.fail();
            },
            meta: {},
          },
        ],
        keys,
      ),
    { code: 'TYPE' },
  );
  const cyclic = { id: 2 };
  cyclic.meta = cyclic;
  assert.throws(() => reconcile(old, [cyclic], keys), { code: 'CYCLE' });
});

test('wrapped entity arrays preserve moved rows, nested entity keys and cross-field aliases', () => {
  const keys = {
    arrayKeys: [
      { path: ['view', 'rows'], field: 'id' },
      { path: ['view', 'rows', 0, 'parts'], field: 'code' },
      { path: ['view', 'rows', 1, 'parts'], field: 'code' },
    ],
  };
  const rows = [
    { id: 'a', parts: [] },
    {
      id: 'b',
      parts: [
        { code: 1, label: 'one', meta: { n: 1 } },
        { code: 2, label: 'two', meta: { n: 2 } },
      ],
    },
  ];
  const base = snapshot({ view: { rows }, selected: rows[1], mirror: rows }, { autoFreeze: true });
  assert.equal(reconcile(base, structuredClone(base), keys), base);
  const input = structuredClone(base);
  input.view.rows.reverse();
  input.selected.parts.reverse();
  input.selected.parts[0].label = 'edited';
  const state = reconcile(base, input, { ...keys, autoFreeze: true });
  assert.equal(state.mirror, state.view.rows);
  assert.equal(state.selected, state.view.rows[0]);
  assert.equal(state.selected.parts[0].meta, base.selected.parts[1].meta);
  assert.equal(state.selected.parts[1], base.selected.parts[0]);
  assert.equal(state.view.rows[1], base.view.rows[0]);
  assert.ok(Object.isFrozen(state.selected.parts));
  assert.deepEqual(state, snapshot(input));
});

test('two wrapped entity lists can split a shared original and shrink to empty', () => {
  const keys = { arrayKeys: ['first', 'second'].map((key) => ({ path: [key], field: 'id' })) };
  const rows = [{ id: 1 }, { id: 2 }];
  const base = snapshot({ first: rows, second: rows });
  const state = reconcile(base, { first: structuredClone(rows), second: structuredClone(rows) }, keys);
  assert.equal(state.first, base.first);
  assert.notEqual(state.first, state.second);
  assert.notEqual(state.first[0], state.second[0]);
  const empty = [];
  const trimmed = reconcile(state, { first: empty, second: empty }, keys);
  assert.equal(trimmed.first, trimmed.second);
  assert.equal(trimmed.first.length, 0);
});

test('wrapped keyed refresh keeps owned inputs, enforces data limits and validates the published root once', () => {
  const cow = createCow({ maxStringUnits: 20 });
  const keys = { arrayKeys: [{ path: ['rows'], field: 'id' }] };
  const base = cow.snapshot({ rows: [{ id: 1, v: 'a' }] });
  const incoming = cow.produce(base, (d) => {
    d.rows[0].v = 'b';
  });
  assert.equal(cow.reconcile(base, incoming, keys), incoming);
  assert.equal(cow.reconcile(base, { rows: incoming.rows }, keys).rows, incoming.rows);
  assert.throws(() => cow.reconcile(base, { rows: [{ id: 1, v: '12345678901234567890' }] }, keys), { code: 'LIMIT' });
  assert.throws(
    () =>
      cow.reconcile(
        base,
        {
          rows: [
            {
              id: 1,
              get v() {
                return assert.fail();
              },
            },
          ],
        },
        keys,
      ),
    { code: 'TYPE' },
  );
  let calls = 0;
  const schema = {
    '~standard': {
      version: 1,
      vendor: 'test',
      validate(value) {
        calls++;
        assert.equal(value, base);
        return { value };
      },
    },
  };
  assert.equal(cow.reconcile(base, structuredClone(base), { ...keys, schema }), base);
  assert.equal(calls, 1);
});

test('late ID indexing includes verified prefix rows when deciding duplicate fallback', () => {
  const keys = { arrayKeys: [{ path: ['rows'], field: 'id' }] };
  const base = snapshot({ rows: [1, 2, 3].map((id) => ({ id, title: 'old', meta: { n: id } })) });
  const raw = structuredClone(base);
  raw.rows[0].title = 'new';
  raw.rows[2].id = 1;
  const state = reconcile(base, raw, keys);
  assert.equal(state.rows[2].meta, base.rows[2].meta);
  assert.equal(state.rows[0].meta, base.rows[0].meta);
  assert.deepEqual(state, snapshot(raw));
});

test('wrapped direct reconciliation agrees with general matching on duplicate IDs and alias patterns', () => {
  const keys = { arrayKeys: [{ path: ['rows'], field: 'id' }] };
  function graph(pattern) {
    const pool = [
      { id: 1, n: 1 },
      { id: 2, n: 1 },
      { id: 1, n: 2 },
    ];
    const rows = [pool[pattern % 3], pool[Math.floor(pattern / 3) % 3], pool[Math.floor(pattern / 9)]];
    return { rows, selected: rows[1] };
  }
  for (let a = 0; a < 27; a++) {
    const old = snapshot(graph(a));
    for (let b = 0; b < 27; b++) {
      const raw = graph(b);
      // An independently admitted incoming root takes the general matching path.
      const general = reconcile(old, snapshot(raw), keys);
      const direct = reconcile(old, raw, keys);
      assert.deepEqual(direct, general);
      assert.equal(direct === old, general === old);
      assert.equal(direct.selected, direct.rows[1]);
      for (let i = 0; i < 3; i++)
        for (let j = 0; j < 3; j++) {
          assert.equal(direct.rows[i] === direct.rows[j], raw.rows[i] === raw.rows[j]);
          assert.equal(direct.rows[i] === old.rows[j], general.rows[i] === old.rows[j]);
        }
    }
  }
});

test('cancellation while matching a later wrapped row discards the entire refresh', () => {
  const base = snapshot({
    rows: [
      { id: 1, title: 'first' },
      { id: 2, title: 'second' },
    ],
  });
  const control = new AbortController();
  const incoming = {
    rows: [
      { id: 2, title: 'edited' },
      new Proxy(
        { id: 1, title: 'first' },
        {
          getOwnPropertyDescriptor(target, key) {
            // The first differing ID already ended the root equality check.
            if (key === 'title') control.abort();
            return Reflect.getOwnPropertyDescriptor(target, key);
          },
        },
      ),
    ],
  };
  assert.throws(
    () =>
      reconcile(base, incoming, {
        arrayKeys: [{ path: ['rows'], field: 'id' }],
        signal: control.signal,
      }),
    { code: 'CANCELLED' },
  );
  assert.equal(base.rows[1].title, 'second');
});

test('nested positional matches reuse a verified subtree within one operation allowance', () => {
  const cow = createCow({ maxOperations: 1800 });
  const nested = () => {
    let v = 1;
    for (let i = 0; i < 40; i++) v = [v];
    return v;
  };
  const old = cow.snapshot({ version: 1, rows: nested() });
  const next = cow.reconcile(old, { version: 2, rows: nested() });
  assert.equal(next.version, 2);
  assert.equal(next.rows, old.rows);
});

test('buffered text after a child edit preserves descriptors, rejects invalid keys and detaches old edges', () => {
  const cow = createCow({ maxStringLength: 8 });
  const base = cow.snapshot({ row: { text: '', sub: { x: 1 } }, kept: null });
  const edit = (d) => {
    const row = d.row;
    row.sub.x++;
    assert.throws(
      () => {
        row['oversized'] = 'x';
      },
      { code: 'LIMIT' },
    );
    assert.throws(
      () => {
        row.__proto__ = 'x';
      },
      { code: 'KEY' },
    );
    assert.throws(
      () => {
        row.text = 'oversized';
      },
      { code: 'LIMIT' },
    );
    row.text = 'edited';
    assert.equal(Object.getOwnPropertyDescriptor(row, 'text').value, 'edited');
    d.row = { text: 'next', sub: { x: 0 } };
    row.text = 'detached';
    d.kept = row;
  };
  const expected = cow.produce(base, edit, { signal: new AbortController().signal });
  const result = cow.produce(base, edit);
  assert.deepEqual(result, expected);
  assert.equal(result.kept.text, 'detached');
  assert.equal(result.kept.sub.x, 2);
  assert.equal(result.row.text, 'next');
  assert.equal(base.row.text, '');
  assert.equal(base.row.sub.x, 1);
});

test('record reflection and revocation also hold for names used by the draft implementation', () => {
  const fields = ['base', 'proxy', 'session', 'revoke', 'parent', 'copy', 'firstChild', 'array', 'get', 'set', 'ownKeys'];
  const base = snapshot(Object.fromEntries(fields.map((key) => [key, { key }])));
  let captured;
  const result = produce(base, (draft) => {
    captured = draft;
    assert.equal(Object.getPrototypeOf(draft), null);
    assert.deepEqual(Reflect.ownKeys(draft), fields);
    for (const key of fields) {
      const field = Object.getOwnPropertyDescriptor(draft, key);
      assert.equal(field.configurable, true);
      assert.equal(field.value, draft[key]);
      assert.equal(field.value.key, key);
    }
    assert.equal('dirtyChild' in draft, false);
    assert.equal(Object.getOwnPropertyDescriptor(draft, 'dirtyChild'), undefined);
    assert.throws(() => Object.preventExtensions(draft), { code: 'DRAFT' });
    delete draft.revoke;
    draft.session.key = 'updated';
  });
  assert.throws(() => Reflect.ownKeys(captured), TypeError);
  assert.equal(base.session.key, 'session');
  assert.equal(result.session.key, 'updated');
  assert.equal('revoke' in result, false);
  assert.equal(result.get, base.get);
});

test('buffered numeric field changes preserve order, aliases, work charges and mixed-value fallback', () => {
  const branch = { label: 'cold' };
  const stock = { 4: 8, x: 2, keep: branch, y: 1, spare: 0 };
  const input = { stock, prior: stock };
  const edit = (d) => {
    d.stock['4']--;
    d.stock.x += 3;
    d.stock.y = -0;
  };
  const base = snapshot(input, { autoFreeze: true });
  const next = produce(base, edit, { autoFreeze: true });
  assert.deepEqual(Object.keys(next.stock), Object.keys(base.stock));
  assert.equal(Object.getPrototypeOf(next.stock), null);
  assert.ok(Object.isFrozen(next.stock));
  assert.deepEqual([next.stock['4'], next.stock.x, next.stock.y], [7, 5, -0]);
  assert.equal(next.stock.keep, base.stock.keep);
  assert.equal(next.prior, base.stock);
  assert.equal(base.stock.y, 1);
  assert.equal(
    produce(base, (d) => {
      d.stock.x++;
      d.stock.y++;
      d.stock.x--;
      d.stock.y--;
    }),
    base,
  );

  // The numeric result can be embedded under limits using its original size.
  // Non-numeric replacements and dirty descendants need the general size calculation.
  const mixed = (d) => {
    d.stock.keep.label = 'hot';
    d.stock.x = 'changed';
    d.stock.y++;
  };
  assert.deepEqual(produce(base, mixed), produce(base, mixed, { signal: { aborted: false } }));
  const withChild = produce(base, (d) => {
    d.stock.keep.label = 'packed';
    edit(d);
  });
  assert.equal(withChild.stock.keep.label, 'packed');
  assert.equal(withChild.prior.keep.label, 'cold');

  // An old object contributes more than a scalar to its parent's size. Reuse
  // the result at an exact node limit to detect stale counts after replacement.
  const compact = createCow({ maxNodes: 7 });
  const original = compact.snapshot({ a: { x: 1, y: 2 }, b: 0, c: 0 });
  const reduced = compact.produce(original, (d) => {
    d.a = 1;
    d.b = 2;
  });
  assert.equal(compact.snapshot({ kept: reduced, extra: [0] }).kept, reduced);

  const limited = createCow({ maxStringUnits: 8 });
  const narrow = limited.snapshot({ a: 0, b: 0, c: 0 });
  assert.throws(
    () =>
      limited.produce(narrow, (d) => {
        d.a = '123';
        d.b = '456';
      }),
    { code: 'LIMIT' },
  );

  // A signal selects the existing general traversal. Check both sides of the
  // exact commit threshold and confirm failed commits leave the input intact.
  const outcomes = new Set();
  for (let maxOperations = 1; maxOperations <= 120; maxOperations++) {
    const cow = createCow({ maxOperations });
    let start;
    try {
      start = cow.snapshot(input);
    } catch (error) {
      assert.equal(error.code, 'LIMIT');
      continue;
    }
    function run(options) {
      try {
        return cow.produce(start, edit, options).stock.x;
      } catch (error) {
        assert.equal(error.code, 'LIMIT');
        return error.code;
      }
    }
    const result = run();
    assert.equal(result, run({ signal: { aborted: false } }));
    outcomes.add(result);
    assert.equal(start.stock.x, 2);
  }
  assert.deepEqual(outcomes, new Set(['LIMIT', 5]));
});

test('multi-field publication through an array preserves aliases and the commit threshold', () => {
  const stock = { a: 10, b: 4, c: 1, d: 0, e: 0 };
  const input = { rows: [{ stock }, { stock }], stable: { flag: true } };
  const ordinaryTraversal = { signal: { aborted: false } };
  for (const kind of ['transfer', 'revert-first', 'revert-second', 'other-branch']) {
    const edit = (draft) => {
      const leaf = draft.rows[0].stock;
      leaf.a--;
      leaf.b++;
      leaf.c++;
      if (kind === 'revert-first') leaf.a++;
      if (kind === 'revert-second') leaf.b--;
      if (kind === 'other-branch') draft.stable.flag = false;
    };
    const outcomes = new Set();
    for (let limit = 1; limit <= 140; limit++) {
      const engine = createCow({ maxOperations: limit, autoFreeze: true });
      let base;
      try {
        base = engine.snapshot(input);
      } catch (error) {
        assert.equal(error.code, 'LIMIT');
        continue;
      }
      function run(options) {
        try {
          return engine.produce(base, edit, options);
        } catch (error) {
          assert.equal(error.code, 'LIMIT');
          return error.code;
        }
      }
      const result = run();
      assert.deepEqual(result, run(ordinaryTraversal));
      outcomes.add(result === 'LIMIT' ? 'limited' : 'committed');
      assert.equal(base.rows[0].stock, base.rows[1].stock);
      assert.equal(base.rows[0].stock.a, 10);
      if (result === 'LIMIT') continue;
      assert.equal(result.rows[1], base.rows[1]);
      assert.notEqual(result.rows[0].stock, base.rows[0].stock);
      assert.equal(result.stable === base.stable, kind !== 'other-branch');
      assert.ok(Object.isFrozen(result.rows) && Object.isFrozen(result.rows[0].stock));
    }
    assert.deepEqual(outcomes, new Set(['limited', 'committed']));
  }
});
