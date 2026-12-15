import { test } from 'vite-plus/test';
import assert from 'node:assert/strict';
import { createCow, snapshot, replaceRoot, produce, produceWithPatches, applyPatches, CowError } from '../dist/index.mjs';
const err = (code) => (e) => e instanceof CowError && e.code === code;

test('engine limits are copied, frozen and checked when an engine is created', () => {
  const overrides = { maxArrayLength: 2 };
  const engine = createCow(overrides);
  overrides.maxArrayLength = 100;
  assert.ok(Object.isFrozen(engine.limits));
  assert.equal(engine.limits.maxArrayLength, 2);
  assert.deepEqual(engine.snapshot([1, 2]), [1, 2]);
  assert.throws(() => engine.snapshot([1, 2, 3]), err('LIMIT'));
  for (const invalid of [
    { maxNodes: 0 },
    { maxPatches: 1.5 },
    { maxOperations: Infinity },
    { maxDepth: 257 },
    { maxArrayLength: 0xffff_ffff },
  ]) {
    assert.throws(() => createCow(invalid), err('LIMIT'));
  }
});

test('no globally discoverable draft metadata; reflection returns revocable drafts', () => {
  const s = snapshot({ nested: { value: 1 }, a: [{ value: 2 }] });
  let leaked, reflected;
  const n = produce(s, (d) => {
    assert.equal(d[Symbol.for('__MUTATIVE_PROXY_DRAFT__')], undefined);
    assert.equal(Object.getOwnPropertySymbols(d).length, 0);
    assert.equal(Object.getPrototypeOf(d), null);
    assert.equal(Object.getPrototypeOf(d.a), null);
    leaked = Object.getOwnPropertyDescriptor(d, 'nested').value;
    reflected = Object.getOwnPropertyDescriptors(d.a)['0'].value;
    assert.equal(leaked, d.nested);
    assert.equal(reflected, d.a[0]);
    leaked.value = 7;
    reflected.value = 9;
  });
  assert.equal(s.nested.value, 1);
  assert.equal(s.a[0].value, 2);
  assert.equal(n.nested.value, 7);
  assert.equal(n.a[0].value, 9);
  assert.throws(() => leaked.value, TypeError);
  assert.throws(() => reflected.value, TypeError);
});
test('reserved keys are rejected at admission, draft writes and every patch segment', () => {
  const s = snapshot({ a: { value: 1 }, list: [0] });
  for (const k of ['__proto__', 'constructor', 'prototype']) {
    const o = Object.create(null);
    Object.defineProperty(o, k, { value: {}, enumerable: true });
    assert.throws(() => snapshot(o), err('KEY'));
    assert.throws(
      () =>
        produce(s, (d) => {
          d.a[k] = {};
        }),
      err('KEY'),
    );
    for (const path of [[k], ['a', k], [k, 'polluted'], ['a', k, 'polluted']]) {
      assert.throws(() => applyPatches(s, [{ op: 'set', path, value: true }]), err('KEY'));
    }
  }
  assert.equal(Object.prototype.polluted, undefined);
});
test('inherited and accessor properties cannot be traversed by patches', () => {
  const s = snapshot({ a: { value: 1 }, list: [0] });
  for (const path of [
    ['toString', 'x'],
    ['a', 'toString', 'x'],
    ['list', 'map', 'x'],
    ['list', 0, 'x'],
  ]) {
    assert.throws(() => applyPatches(s, [{ op: 'set', path, value: 1 }]), CowError);
  }
  const p = Object.create({ op: 'set' });
  p.path = ['a'];
  p.value = 2;
  assert.throws(() => applyPatches(s, [p]), CowError);
  let calls = 0;
  const accessor = {
    op: 'set',
    path: ['a'],
    get value() {
      calls++;
      return 2;
    },
  };
  assert.throws(() => applyPatches(s, [accessor]), CowError);
  assert.equal(calls, 0);
});

test('array subclasses are rejected for state, patch batches, paths and splice items', () => {
  class Rows extends Array {}
  const rows = Rows.of(1);
  const base = snapshot({ rows: [0] });
  assert.throws(() => snapshot(rows), err('TYPE'));
  assert.throws(() => replaceRoot(base, rows), err('TYPE'));
  assert.throws(
    () =>
      produce(base, (d) => {
        d.rows = rows;
      }),
    err('TYPE'),
  );
  const set = { op: 'set', path: ['rows', 0], value: 1 };
  for (const batch of [
    Rows.of(set),
    [{ ...set, path: Rows.of('rows', 0) }],
    [{ op: 'splice', path: ['rows'], index: 0, deleteCount: 1, items: rows }],
  ]) {
    assert.throws(() => applyPatches(base, batch), err('PATCH'));
  }
  assert.deepEqual(base.rows, [0]);
});
test('getters, setters, custom prototypes, mutable built-ins and symbols are rejected', () => {
  let calls = 0;
  const g = {
    get x() {
      calls++;
      return 1;
    },
  };
  const setter = {
    set x(v) {
      calls++;
    },
  };
  const hidden = Object.defineProperty({}, 'hidden', { value: 1 });
  const symbol = { [Symbol('x')]: 1 };
  // eslint-disable-next-line no-sparse-arrays -- This rejection fixture deliberately has a missing index.
  const sparse = [, 1];
  const customArray = [1];
  customArray.x = 2;
  for (const input of [
    g,
    setter,
    hidden,
    symbol,
    sparse,
    customArray,
    new Date(),
    new Map(),
    new Set(),
    new Uint8Array(2),
    new ArrayBuffer(2),
    new WeakMap(),
    /a/,
    new Error(),
    Object.create({ a: 1 }),
    { x: () => 1 },
    { x: 1n },
    { x: Infinity },
    { x: NaN },
  ]) {
    assert.throws(() => snapshot(input), CowError);
    assert.throws(
      () =>
        produce(snapshot({ a: null }), (d) => {
          d.a = input;
        }),
      CowError,
    );
  }
  assert.equal(calls, 0);
});
test('own properties do not invoke inherited setters while admitting or updating', () => {
  let calls = 0;
  Object.defineProperty(Object.prototype, '__cow_test_setter__', {
    set() {
      calls++;
    },
    configurable: true,
  });
  try {
    const o = Object.create(null);
    o.__cow_test_setter__ = 1;
    // Include a record wide enough to exercise the bulk shallow copy.
    Object.assign(o, { same: {}, other: {}, list: [] });
    const s = snapshot(o, { autoFreeze: true });
    const n = produce(
      s,
      (d) => {
        d.__cow_test_setter__ = 2;
      },
      { autoFreeze: true },
    );
    assert.equal(n.__cow_test_setter__, 2);
    assert.deepEqual(Object.keys(n), Object.keys(o));
    assert.equal(Object.getPrototypeOf(n), null);
    assert.equal(s.__cow_test_setter__, 1);
    assert.equal(n.same, s.same);
    assert.notEqual(n.same, o.same);
    assert.notEqual(n.same, n.other);
    assert.ok(Array.isArray(n.list) && Object.isFrozen(n.list));
    assert.equal(calls, 0);
  } finally {
    delete Object.prototype.__cow_test_setter__;
  }
});
test('array admission fills own slots in index order for either allocation mode', () => {
  for (const options of [{ autoFreeze: true }, { maxAllocationSlots: 1000, autoFreeze: true }]) {
    const engine = createCow(options);
    const row = { n: 1 };
    const input = [row, 7, row];
    // Reflection order may differ from array order. Even an inherited numeric
    // setter must never observe the private destination or any admitted child.
    const observed = new Proxy(input, { ownKeys: () => ['2', 'length', '0', '1'] });
    let calls = 0,
      output;
    Object.defineProperty(Array.prototype, '1', {
      configurable: true,
      set() {
        calls++;
      },
    });
    try {
      output = engine.snapshot(observed);
    } finally {
      delete Array.prototype[1];
    }
    assert.equal(calls, 0);
    assert.deepEqual(Object.keys(output), ['0', '1', '2']);
    assert.equal(output[1], 7);
    assert.equal(output[0], output[2]);
    assert.notEqual(output[0], row);
    assert.ok(Object.isFrozen(output));
    assert.ok(Object.isFrozen(output[0]));
  }
});
test('proxy mutation surfaces reject prototype and descriptor changes', () => {
  const s = snapshot({ a: { x: 1 }, list: [1] });
  for (const recipe of [
    (d) => {
      Object.defineProperty(d.a, 'x', { value: 3 });
    },
    (d) => {
      Object.setPrototypeOf(d.a, { x: 9 });
    },
    (d) => {
      Object.preventExtensions(d.a);
    },
    (d) => {
      Object.freeze(d.a);
    },
    (d) => {
      Reflect.set(d.a, 'x', 2, {});
    },
    (d) => {
      d.a[Symbol('x')] = 7;
    },
    (d) => {
      d.list.extra = 1;
    },
    (d) => {
      delete d.list.length;
    },
  ])
    assert.throws(() => produce(s, recipe), CowError);
  assert.equal(s.a.x, 1);
});

test('array reflection tracks holes and length through edits and rejected descriptor changes', () => {
  const base = snapshot([1, 2]);
  const next = produce(base, (draft) => {
    // length is the one permanent target key, even when the draft is empty
    // or some of its elements are temporarily absent.
    const check = (length, indices) => {
      assert.deepEqual(Reflect.ownKeys(draft), [...indices, 'length']);
      assert.equal(Reflect.has(draft, 'length'), true);
      assert.equal(Reflect.get(draft, 'length'), length);
      assert.deepEqual(Reflect.getOwnPropertyDescriptor(draft, 'length'), {
        value: length,
        writable: true,
        enumerable: false,
        configurable: false,
      });
    };
    check(2, ['0', '1']);
    draft.length = 0;
    check(0, []);
    draft.length = 3;
    check(3, []);
    draft[2] = 7;
    check(3, ['2']);
    assert.equal(Reflect.deleteProperty(draft, '2'), true);
    check(3, []);
    assert.throws(() => Reflect.deleteProperty(draft, 'length'), err('KEY'));
    assert.throws(() => Reflect.defineProperty(draft, 'length', { writable: false }), err('DRAFT'));
    check(3, []);
    draft.fill(4);
    check(3, ['0', '1', '2']);
  });
  assert.deepEqual(next, [4, 4, 4]);
  assert.deepEqual(base, [1, 2]);
});

test('rejected reflection keeps live drafts editable and alternate receivers unchanged', () => {
  for (const input of [{ 0: 1 }, [1]]) {
    const base = snapshot(input);
    const next = produce(base, (draft) => {
      const receiver = {};
      for (const reject of [
        () => Reflect.set(draft, '0', 2, receiver),
        () => Reflect.setPrototypeOf(draft, null),
        () => Reflect.preventExtensions(draft),
        () => Object.seal(draft),
        () => Reflect.defineProperty(draft, '0', { configurable: false }),
      ])
        assert.throws(reject, err('DRAFT'));
      assert.deepEqual(receiver, {});
      assert.equal(Reflect.get(draft, '0'), 1);
      assert.equal(Reflect.isExtensible(draft), true);
      assert.equal(Reflect.getPrototypeOf(draft), null);
      assert.throws(() => Reflect.apply(draft, undefined, []), TypeError);
      assert.throws(() => Reflect.construct(draft, []), TypeError);
      assert.equal(Reflect.set(draft, '0', 3), true);
    });
    assert.equal(next[0], 3);
    assert.equal(base[0], 1);
  }
});

test('all eleven object traps reject revoked record and array drafts after commit or abort', () => {
  const base = snapshot({ rows: [1] });
  const operations = [
    (draft) => Reflect.getPrototypeOf(draft),
    (draft) => Reflect.setPrototypeOf(draft, null),
    (draft) => Reflect.isExtensible(draft),
    (draft) => Reflect.preventExtensions(draft),
    (draft) => Reflect.getOwnPropertyDescriptor(draft, '0'),
    (draft) => Reflect.defineProperty(draft, '0', { value: 1 }),
    (draft) => Reflect.has(draft, '0'),
    (draft) => Reflect.get(draft, '0'),
    (draft) => Reflect.set(draft, '0', 1),
    (draft) => Reflect.deleteProperty(draft, '0'),
    (draft) => Reflect.ownKeys(draft),
  ];
  const failure = new Error('abort recipe');
  for (const abort of [false, true]) {
    let record, array;
    const run = () =>
      produce(base, (draft) => {
        record = draft;
        array = draft.rows;
        delete draft.rows;
        if (abort) throw failure;
      });
    if (abort) assert.throws(run, (e) => e === failure);
    else assert.equal(Object.hasOwn(run(), 'rows'), false);
    for (const operation of operations) {
      assert.throws(() => operation(record), TypeError);
      assert.throws(() => operation(array), TypeError);
    }
    assert.deepEqual(base.rows, [1]);
  }
});
test('all drafts revoke on success, exceptions, invalid return and failed finalization', () => {
  const s = snapshot({ a: { x: 1 }, list: [1, 2] });
  for (const fail of ['throw', 'return', 'sparse', 'cycle', 'ok']) {
    let root, child, arr;
    const run = () =>
      produce(s, (d) => {
        root = d;
        child = d.a;
        arr = d.list;
        if (fail === 'throw') throw new Error('test');
        if (fail === 'return') return {};
        if (fail === 'sparse') delete d.list[0];
        if (fail === 'cycle') d.a = d;
        if (fail === 'ok') d.a.x = 2;
      });
    if (fail === 'ok') run();
    else assert.throws(run);
    assert.throws(() => root.a, TypeError);
    assert.throws(() => child.x, TypeError);
    assert.throws(() => arr[0], TypeError);
  }
  assert.equal(s.a.x, 1);
});
test('cycle detection handles input, new values, direct and indirect draft links', () => {
  const cyclic = {};
  cyclic.x = cyclic;
  assert.throws(() => snapshot(cyclic), err('CYCLE'));
  const s = snapshot({ a: { x: 1 }, b: { x: 2 } });
  assert.throws(
    () =>
      produce(s, (d) => {
        d.a.x = cyclic;
      }),
    err('CYCLE'),
  );
  assert.throws(
    () =>
      produce(s, (d) => {
        d.a.x = d.a;
      }),
    err('CYCLE'),
  );
  assert.throws(
    () =>
      produce(s, (d) => {
        d.a.x = d.b;
        d.b.x = d.a;
      }),
    err('CYCLE'),
  );
});
test('drafts cannot be admitted to another transaction, even if revoked', () => {
  const s = snapshot({ a: { x: 1 } });
  let leaked;
  produce(s, (d) => {
    leaked = d.a;
    assert.throws(() => produce(d, () => assert.fail('invalid base admitted')), err('OWNERSHIP'));
    assert.throws(() => snapshot(d.a), err('DRAFT'));
    assert.throws(
      () =>
        produce(s, (other) => {
          other.a = d.a;
        }),
      err('DRAFT'),
    );
    assert.throws(() => {
      d.a.x = { nested: d };
    }, err('DRAFT'));
  });
  assert.throws(() => snapshot(leaked), err('DRAFT'));
});
test('atomic patch failure never publishes partial changes', () => {
  const s = snapshot({ balance: 100, a: [1, 2] });
  assert.throws(
    () =>
      applyPatches(s, [
        { op: 'set', path: ['balance'], value: 0 },
        { op: 'splice', path: ['a'], index: 0, deleteCount: 1, items: [7] },
        { op: 'remove', path: ['missing'] },
      ]),
    err('PATCH'),
  );
  assert.equal(s.balance, 100);
  assert.deepEqual(s.a, [1, 2]);
});

test('retained authorization arguments stay frozen while later operations edit the admitted values', () => {
  const base = snapshot({ rows: [], selected: null });
  const row = { detail: { n: 1 } };
  const path = ['rows'];
  const items = [row];
  const batch = [
    { op: 'splice', path, index: 0, deleteCount: 0, items },
    { op: 'set', path: ['rows', 0, 'detail', 'n'], value: 2 },
  ];
  let retained;
  const result = applyPatches(base, batch, {
    autoFreeze: true,
    authorize(patch) {
      if (patch.op === 'splice') {
        retained = patch;
        assert.notEqual(patch.path, path);
        assert.notEqual(patch.items, items);
        assert.notEqual(patch.items[0].detail, row.detail);
        for (const value of [patch, patch.path, patch.items, patch.items[0], patch.items[0].detail]) {
          assert.ok(Object.isFrozen(value));
        }
        // These objects still belong to the caller. The current operation
        // must use exactly the path and values already presented for approval.
        path[0] = 'selected';
        row.detail.n = 50;
        items.length = 0;
      }
      return true;
    },
  });
  assert.equal(result.rows[0].detail.n, 2);
  assert.equal(result.selected, null);
  assert.equal(retained.items[0].detail.n, 1);
  assert.equal(Reflect.set(retained.items[0].detail, 'n', 3), false);
  assert.deepEqual(base.rows, []);
});

test('a later admission failure skips all policy and schema calls', () => {
  const base = snapshot({ n: 1 });
  const first = { op: 'set', path: ['n'], value: 2 };
  for (const [invalid, code] of [
    [{ op: 'unknown', path: [] }, 'PATCH'],
    [{ op: 'set', path: [], value: {} }, 'PATCH'],
    [{ op: 'remove', path: [] }, 'PATCH'],
    [{ op: 'remove', path: ['rows', 0] }, 'PATCH'],
    [{ op: 'splice', path: [], index: -1, deleteCount: 0, items: [] }, 'PATCH'],
    [{ op: 'replaceRoot', path: [], value: new Date() }, 'TYPE'],
  ]) {
    let calls = 0;
    const options = {
      authorize() {
        calls++;
        return false;
      },
      schema: {
        '~standard': {
          version: 1,
          vendor: 'test',
          validate() {
            assert.fail('schema ran');
          },
        },
      },
    };
    assert.throws(() => applyPatches(base, [first, invalid], options), err(code));
    assert.equal(calls, 0);
    assert.equal(base.n, 1);
  }
});

test('policy sees the original contents of every later operation', () => {
  const base = snapshot({ n: 0 });
  const replacement = { rows: [], tag: 'original' };
  const row = { n: 1 };
  const change = { op: 'set', path: ['rows', 0, 'n'], value: 2 };
  const insert = { op: 'splice', path: ['rows'], index: 0, deleteCount: 0, items: [row] };
  const remove = { op: 'remove', path: ['tag'] };
  const batch = [{ op: 'set', path: ['n'], value: 7 }, { op: 'replaceRoot', path: [], value: replacement }, insert, change, remove];
  const seen = [];
  const result = applyPatches(base, batch, {
    authorize(p) {
      if (!seen.length) {
        replacement.rows.push({ n: 99 });
        row.n = 50;
        insert.items.length = 0;
        change.path[0] = 'other';
        change.value = 42;
        remove.path[0] = 'rows';
        batch.length = 0;
      }
      seen.push(p);
      return true;
    },
  });
  assert.deepEqual(
    seen.map((p) => p.op),
    ['set', 'replaceRoot', 'splice', 'set', 'remove'],
  );
  assert.equal(seen[1].value.rows.length, 0);
  assert.equal(seen[2].items[0].n, 1);
  assert.deepEqual(
    result.rows.map((r) => r.n),
    [2],
  );
  assert.equal(Object.hasOwn(result, 'tag'), false);
  assert.equal(base.n, 0);
});

test('a target failure stops policy at that operation and skips the final schema', () => {
  const base = snapshot({ n: 1 });
  const write = { op: 'set', path: ['n'], value: 2 };
  const seen = [];
  assert.throws(
    () =>
      applyPatches(base, [write, { op: 'remove', path: ['missing'] }, write], {
        authorize(p) {
          seen.push(p.op);
          return true;
        },
        schema: {
          '~standard': {
            version: 1,
            vendor: 'test',
            validate() {
              assert.fail('schema ran');
            },
          },
        },
      }),
    err('PATCH'),
  );
  assert.deepEqual(seen, ['set', 'remove']);
  assert.equal(base.n, 1);
});

test('batch admission also precedes target lookup when policy is omitted', () => {
  const base = snapshot({});
  const missingTarget = { op: 'remove', path: ['missing'] };
  const invalidValue = { op: 'set', path: ['n'], value: new Date() };
  assert.throws(() => applyPatches(base, [missingTarget, invalidValue]), err('TYPE'));
  assert.deepEqual(Object.keys(base), []);
});

test('exhausting logical work during batch admission skips policy', () => {
  const cow = createCow({ maxOperations: 21 });
  const base = cow.snapshot({ n: 0 });
  const patch = { op: 'set', path: ['n'], value: 0 };
  assert.equal(cow.applyPatches(base, [patch]), base);
  assert.throws(
    () =>
      cow.applyPatches(base, [patch, patch], {
        authorize() {
          assert.fail('policy ran before admission finished');
        },
      }),
    err('LIMIT'),
  );
  assert.equal(base.n, 0);
});

test('foreign snapshots are copied on admission and rejected as transaction bases', () => {
  const first = createCow(),
    second = createCow();
  const row = { n: 1 };
  const original = first.snapshot({ rows: [row, row] });
  const copy = second.snapshot(original);
  assert.equal(copy.rows[0], copy.rows[1]);
  for (const [source, imported] of [
    [original, copy],
    [original.rows, copy.rows],
    [original.rows[0], copy.rows[0]],
  ]) {
    assert.notEqual(source, imported);
    assert.equal(first.isSnapshot(imported), false);
    assert.equal(second.isSnapshot(source), false);
    assert.equal(second.snapshot(imported), imported);
    assert.throws(() => second.produce(source, () => assert.fail('foreign recipe ran')), err('OWNERSHIP'));
    assert.throws(() => second.produceWithPatches(source, () => assert.fail('foreign recipe ran')), err('OWNERSHIP'));
    assert.throws(() => second.replaceRoot(source, imported), err('OWNERSHIP'));
    assert.throws(() => second.applyPatches(source, []), err('OWNERSHIP'));
  }
  const change = first.produceWithPatches(original, (d) => {
    d.rows.push({ n: 3 });
  });
  const replay = second.applyPatches(copy, change.patches);
  assert.deepEqual(replay, change.state);
  assert.notEqual(replay.rows[2], change.state.rows[2]);
  assert.equal(replay.rows[0], copy.rows[0]);
  assert.deepEqual(second.applyPatches(replay, change.inversePatches), copy);
});

test('a detached draft stays private to its session before and after that session ends', () => {
  const owner = createCow(),
    other = createCow();
  const base = owner.snapshot({ row: { n: 1 } }),
    foreignBase = other.snapshot({ row: null });
  let detached;
  const checkBoundaries = () => {
    for (const [engine, target] of [
      [owner, base],
      [other, foreignBase],
    ]) {
      assert.equal(engine.isSnapshot(detached), false);
      assert.throws(() => engine.snapshot({ row: detached }), err('DRAFT'));
      assert.throws(
        () =>
          engine.produce(target, (d) => {
            d.row = detached;
          }),
        err('DRAFT'),
      );
      assert.throws(() => engine.replaceRoot(target, detached), err('DRAFT'));
      assert.throws(() => engine.applyPatches(target, [{ op: 'set', path: ['row'], value: detached }]), err('DRAFT'));
    }
  };
  const moved = owner.produce(base, (d) => {
    detached = d.row;
    delete d.row;
    checkBoundaries();
    detached.n = 2;
    d.moved = detached;
  });
  checkBoundaries();
  assert.throws(() => detached.n, TypeError);
  assert.equal(moved.moved.n, 2);
  assert.equal(base.row.n, 1);
  assert.equal(foreignBase.row, null);
});
test('patch protocol rejects coercion, sparse arrays, custom fields and ambiguous indices', () => {
  const s = snapshot({ a: [1, 2] });
  let coerced = 0;
  const key = {
    toString() {
      coerced++;
      return '__proto__';
    },
  };
  const bad = [
    [{ op: 'set', path: ['a', key], value: 2 }],
    [{ op: 'set', path: ['a', '0'], value: 2 }],
    [{ op: 'set', path: ['a', -0], value: 2 }],
    [{ op: 'set', path: ['a', 2], value: 2 }],
    [{ op: 'set', path: [0], value: 2 }],
    [{ op: 'set', path: [], value: 2 }],
    [{ op: 'set', path: ['a'], value: 2, extra: true }],
    [{ op: 'set', path: ['a'] }],
    // eslint-disable-next-line no-sparse-arrays -- This rejection fixture deliberately has a missing index.
    [{ op: 'set', path: ['a', ,], value: 2 }],
    [{ op: 'remove', path: ['a', 0] }],
    [{ op: 'splice', path: ['a'], index: 1, deleteCount: 7, items: [] }],
    // eslint-disable-next-line no-sparse-arrays -- This rejection fixture deliberately has a missing index.
    [{ op: 'splice', path: ['a'], index: 0, deleteCount: 0, items: [,] }],
    [{ op: 'splice', path: ['a'], index: '0', deleteCount: 0, items: [] }],
    [{ op: 'move', path: ['a'] }],
    // eslint-disable-next-line no-sparse-arrays -- This rejection fixture deliberately has a missing index.
    [,],
    null,
    {},
  ];
  for (const p of bad) assert.throws(() => applyPatches(s, p), CowError);
  assert.equal(coerced, 0);
});
test('limits cover size, depth, keys, sparse growth, strings, repeated DAG occurrences and patches', () => {
  const e = createCow({
    maxNodes: 10,
    maxDepth: 3,
    maxObjectKeys: 4,
    maxArrayLength: 4,
    maxStringLength: 6,
    maxStringUnits: 12,
    maxPatches: 2,
  });
  const s = e.snapshot({ a: [1], b: { x: 1 } });
  const v = { n: [1, 2, 3] };
  for (const input of [
    { a: { b: { c: {} } } },
    { a: [1, 2, 3, 4, 5] },
    { abcdefg: 1 },
    { a: '1234567' },
    { a: v, b: v },
    { a: 1, b: 2, c: 3, d: 4, e: 5 },
  ]) {
    assert.throws(() => e.snapshot(input), CowError);
  }
  assert.throws(
    () =>
      e.produce(s, (d) => {
        d.a.length = 5;
      }),
    err('LIMIT'),
  );
  assert.throws(
    () =>
      e.produce(s, (d) => {
        d.a[3] = 9;
      }),
    err('TYPE'),
  );
  assert.throws(
    () =>
      e.produce(s, (d) => {
        d.b.x = { a: { b: 1 } };
      }),
    err('LIMIT'),
  );
  assert.throws(() => e.applyPatches(s, Array(3).fill({ op: 'set', path: ['b', 'x'], value: 2 })), err('LIMIT'));
  assert.throws(
    () =>
      e.produceWithPatches(s, (d) => {
        d.a = [2];
        d.b.x = 2;
        d.c = 1;
      }),
    err('LIMIT'),
  );
});
test('patch work accumulates across operation kinds and independent calls start fresh', () => {
  const cow = createCow({ maxOperations: 55 });
  const base = cow.snapshot({ rows: [0, 1], flag: false });
  const rows = base.rows;
  const batch = [
    { op: 'set', path: ['flag'], value: true },
    { op: 'splice', path: ['rows'], index: 0, deleteCount: 0, items: [7] },
    { op: 'remove', path: ['flag'] },
    { op: 'replaceRoot', path: [], value: base },
  ];
  let state = base;
  for (const patch of batch) state = cow.applyPatches(state, [patch]);
  assert.equal(state, base);
  assert.throws(() => cow.applyPatches(base, batch), err('LIMIT'));
  assert.deepEqual(base.rows, [0, 1]);
  assert.equal(base.rows, rows);
  assert.equal(base.flag, false);
  assert.equal(cow.applyPatches(base, [batch[0]]).flag, true);
});

test('snapshot size limits check the resulting graph while work accumulates across edits', () => {
  // Each replacement fits the node and string limits. The values supersede
  // each other, so only the last one's size contributes to the final graph.
  const cow = createCow({ maxNodes: 3, maxStringUnits: 5 });
  const base = cow.snapshot({});
  const set = (key, value) => ({ op: 'set', path: [key], value });
  const changes = ['aaa', 'bbb', 'ccc'].map((value) => set('x', value));
  assert.equal(cow.applyPatches(base, changes).x, 'ccc');
  // Each single addition is valid. Together the string units exceed five.
  assert.equal(cow.applyPatches(base, [set('y', 'd')]).y, 'd');
  assert.throws(() => cow.applyPatches(base, [...changes, set('y', 'd')]), err('LIMIT'));
  assert.deepEqual(Object.keys(base), []);
});

test('logical operation budget fails closed even when recipe catches the exception', () => {
  const e = createCow({ maxOperations: 40 });
  const s = e.snapshot({ x: 0 });
  assert.throws(
    () =>
      e.produce(s, (d) => {
        try {
          for (let i = 0; i < 100; i++) d.x++;
        } catch {}
      }),
    err('LIMIT'),
  );
  assert.equal(s.x, 0);
});
test('native async recipes are rejected before execution', () => {
  const s = snapshot({ x: 1 });
  let ran = false;
  assert.throws(
    () =>
      produce(s, async (d) => {
        ran = true;
        d.x++;
      }),
    err('RECIPE'),
  );
  assert.equal(ran, false);
});
test('own key limit is enforced before new draft property insertion', () => {
  const e = createCow({ maxObjectKeys: 2 });
  const s = e.snapshot({ a: 1, b: 2 });
  const n = e.produce(s, (d) => {
    assert.throws(() => {
      d.c = 3;
    }, err('LIMIT'));
    assert.equal(Object.hasOwn(d, 'c'), false);
    delete d.b;
    d.c = 3;
  });
  assert.deepEqual(Object.keys(n), ['a', 'c']);
});
test('optional authorization sees frozen normalized operations and denial aborts publication', () => {
  const s = snapshot({ public: { count: 1 }, private: { value: 7 }, list: [0] });
  const seen = [];
  const authorize = (patch) => {
    assert.ok(Object.isFrozen(patch) && Object.isFrozen(patch.path));
    if (patch.op === 'set' && typeof patch.value === 'object') assert.ok(Object.isFrozen(patch.value));
    if (patch.op === 'splice') assert.ok(Object.isFrozen(patch.items));
    seen.push(patch.op);
    return patch.path[0] === 'public' || patch.path[0] === 'list';
  };
  const n = applyPatches(
    s,
    [
      { op: 'set', path: ['public'], value: { count: 2 } },
      { op: 'splice', path: ['list'], index: 0, deleteCount: 0, items: [7] },
    ],
    { authorize, autoFreeze: true },
  );
  assert.equal(n.public.count, 2);
  assert.deepEqual(n.list, [7, 0]);
  assert.deepEqual(seen, ['set', 'splice']);
  assert.throws(
    () =>
      applyPatches(
        s,
        [
          { op: 'set', path: ['public', 'count'], value: 99 },
          { op: 'set', path: ['private', 'value'], value: 0 },
        ],
        { authorize },
      ),
    err('AUTHORIZATION'),
  );
  assert.equal(s.public.count, 1);
  assert.equal(s.private.value, 7);
  assert.throws(
    () => applyPatches(s, [{ op: 'set', path: ['public', 'count'], value: 2 }], { authorize: () => 'yes' }),
    err('AUTHORIZATION'),
  );
});

test('read-only finalization still charges the root visit and revokes on budget failure', () => {
  const cow = createCow({ maxOperations: 2 });
  const base = cow.snapshot({});
  let root;
  assert.throws(
    () =>
      cow.produce(base, (draft) => {
        root = draft;
      }),
    err('LIMIT'),
  );
  assert.throws(() => Object.keys(root), TypeError);
});

test('replacement checks ownership, admission and resource limits before publication', () => {
  const e = createCow({ maxArrayLength: 2 });
  const base = e.snapshot({ a: 1 });
  assert.throws(() => replaceRoot(base, {}), err('OWNERSHIP'));
  const cycle = {};
  cycle.self = cycle;
  for (const [invalid, code] of [
    [cycle, 'CYCLE'],
    [null, 'TYPE'],
    [new Date(), 'TYPE'],
    [[1, 2, 3], 'LIMIT'],
  ]) {
    assert.throws(() => e.replaceRoot(base, invalid), err(code));
    assert.throws(() => e.applyPatches(base, [{ op: 'replaceRoot', path: [], value: invalid }]), err(code));
  }
  e.produce(base, (d) => {
    assert.throws(() => e.replaceRoot(base, d), err('DRAFT'));
  });
  assert.equal(base.a, 1);
});

test('root patches require explicit operation, exact shape and authorization before replay', () => {
  const frozen = createCow({ autoFreeze: true });
  const base = frozen.snapshot({ n: 1 });
  const change = frozen.replaceRoot(base, { n: 2 });
  const write = { op: 'set', path: ['n'], value: 3 };
  const [root] = change.patches;
  const seen = [];
  assert.throws(
    () =>
      frozen.applyPatches(base, [write, root], {
        authorize(p) {
          seen.push(p.op);
          if (p.op === 'replaceRoot') assert.ok([p, p.path, p.value].every(Object.isFrozen));
          return p.op === 'set';
        },
      }),
    err('AUTHORIZATION'),
  );
  assert.deepEqual(seen, ['set', 'replaceRoot']);
  for (const invalid of [
    { ...root, path: ['n'] },
    { ...root, extra: 1 },
    { op: 'replaceRoot', path: [] },
    { op: 'set', path: [], value: {} },
    { op: 'remove', path: [] },
  ]) {
    assert.throws(() => frozen.applyPatches(base, [invalid]), CowError);
  }
  assert.throws(() => frozen.applyPatches(base, [root, write, { op: 'remove', path: ['missing'] }]), err('PATCH'));
  assert.equal(base.n, 1);
  assert.equal(change.state.n, 2);
});

test('forward or inverse patch generation can abort after the recipe has finished', () => {
  const cases = [
    {
      edit: (d) => {
        d.first = 7;
        d.second.n = 8;
      },
      forward: 2,
      inverse: 2,
    },
    // Restoring the first key in its original insertion order takes three
    // operations, although deleting it takes just one forward operation.
    {
      edit: (d) => {
        delete d.first;
      },
      forward: 1,
      inverse: 3,
    },
  ];
  for (const { edit, forward, inverse } of cases) {
    const input = { first: 1, second: { n: 2 } };
    const reference = produceWithPatches(snapshot(input), edit);
    assert.equal(reference.patches.length, forward);
    assert.equal(reference.inversePatches.length, inverse);

    const engine = createCow({ maxPatches: 1 });
    const base = engine.snapshot(input);
    let root, child;
    assert.throws(
      () =>
        engine.produceWithPatches(base, (draft) => {
          root = draft;
          child = draft.second;
          edit(draft);
        }),
      err('LIMIT'),
    );
    assert.throws(() => Object.keys(root), TypeError);
    assert.throws(() => child.n, TypeError);
    assert.deepEqual(Object.keys(base), ['first', 'second']);
    assert.equal(base.first, 1);
    assert.equal(base.second.n, 2);
    assert.equal(
      engine.produce(base, (d) => {
        d.first++;
      }).first,
      2,
    );
  }
});

test('unsupported scalar types are rejected at the root, in both containers and on patch replay', () => {
  const base = snapshot({ n: 1 });
  for (const value of [NaN, Infinity, -Infinity, 1n, Symbol('value'), () => 1]) {
    for (const input of [value, [value], { value }]) {
      assert.throws(() => snapshot(input), err('TYPE'));
    }
    assert.throws(() => applyPatches(base, [{ op: 'set', path: ['n'], value }]), err('TYPE'));
  }
  assert.equal(base.n, 1);
});

test('string limits count UTF-16 code units for leaves and record keys', () => {
  const engine = createCow({ maxStringLength: 2, maxStringUnits: 3 });
  assert.equal(engine.snapshot({ a: '🚀' }).a, '🚀');
  assert.deepEqual(engine.snapshot(['🚀', 'x']), ['🚀', 'x']);
  assert.throws(() => engine.snapshot({ ab: '🚀' }), err('LIMIT'));
  assert.throws(() => engine.snapshot(['🚀x']), err('LIMIT'));
});

test('caught write rejections preserve valid edits and leave the rejected field untouched', () => {
  const engine = createCow({ maxStringLength: 8 });
  const base = engine.snapshot({ n: 1, data: 'old' });
  const cyclic = {};
  cyclic.self = cyclic;
  const change = engine.produceWithPatches(base, (d) => {
    d.n++;
    assert.throws(() => {
      d.data = new Date();
    }, err('TYPE'));
    assert.throws(() => {
      d.data = cyclic;
    }, err('CYCLE'));
    assert.throws(() => {
      d.data = 'oversized';
    }, err('LIMIT'));
    assert.throws(() => {
      d.constructor = 0;
    }, err('KEY'));
    assert.throws(() => Object.preventExtensions(d), err('DRAFT'));
    assert.equal(d.data, 'old');
    d.n++;
  });
  assert.equal(change.state.n, 3);
  assert.deepEqual(change.patches, [{ op: 'set', path: ['n'], value: 3 }]);
  assert.deepEqual(engine.applyPatches(change.state, change.inversePatches), base);
});

test('a caught failure in a multi-write array method keeps completed writes in the draft', () => {
  const base = snapshot([1]);
  const change = produceWithPatches(base, (d) => {
    assert.throws(() => d.push(2, new Date()), err('TYPE'));
    assert.deepEqual([...d], [1, 2]);
    d.push(3);
  });
  assert.deepEqual(change.state, [1, 2, 3]);
  assert.deepEqual(applyPatches(base, change.patches), change.state);
  assert.deepEqual(applyPatches(change.state, change.inversePatches), base);
  assert.throws(
    () =>
      produce(base, (d) => {
        d.push(2, new Date());
      }),
    err('TYPE'),
  );
  assert.deepEqual(base, [1]);
});

test('a throwing comparator preserves an independent inner edit and follows outer recipe rollback', () => {
  const base = snapshot([
    { rank: 2, seen: false },
    { rank: 1, seen: false },
  ]);
  const failure = new Error('stop comparison');
  for (const catchInRecipe of [false, true]) {
    let outerRow, innerRow, inner;
    const run = () =>
      produceWithPatches(base, (draft) => {
        const sort = () =>
          draft.sort(() => {
            outerRow = draft[0];
            outerRow.seen = true;
            inner = produce(base, (nested) => {
              innerRow = nested[1];
              innerRow.seen = true;
              assert.equal(nested[0].seen, false);
            });
            assert.throws(() => innerRow.rank, TypeError);
            assert.equal(draft[1].seen, false);
            throw failure;
          });
        if (catchInRecipe) assert.throws(sort, (error) => error === failure);
        else sort();
      });
    if (catchInRecipe) {
      const change = run();
      assert.deepEqual(
        change.state.map((row) => row.rank),
        [2, 1],
      );
      assert.equal(change.state[0].seen, true);
      assert.equal(change.state[1], base[1]);
      assert.deepEqual(applyPatches(base, change.patches), change.state);
      assert.deepEqual(applyPatches(change.state, change.inversePatches), base);
    } else assert.throws(run, (error) => error === failure);
    assert.equal(inner[1].seen, true);
    assert.equal(inner[0], base[0]);
    assert.throws(() => outerRow.seen, TypeError);
    assert.deepEqual(
      base.map((row) => row.seen),
      [false, false],
    );
  }
});

test('exhausting a nested call’s work budget leaves the outer call able to finish', () => {
  const engine = createCow({ maxOperations: 64 });
  const base = engine.snapshot({ n: 1 });
  let inner;
  const next = engine.produce(base, (outer) => {
    assert.throws(
      () =>
        engine.produce(base, (d) => {
          inner = d;
          d.n = 10;
          assert.throws(() => {
            for (let i = 0; i < 64; i++) void d.n;
          }, err('LIMIT'));
          assert.throws(() => {
            d.n = 11;
          }, err('LIMIT'));
        }),
      err('LIMIT'),
    );
    assert.throws(() => inner.n, TypeError);
    outer.n++;
  });
  assert.equal(next.n, 2);
  assert.equal(base.n, 1);
});

test('a throwing patch policy preserves its exception and stops the entire batch', () => {
  const base = snapshot({ n: 0 });
  const failure = new Error('policy failed');
  const seen = [];
  const batch = [1, 2, 3].map((value) => ({ op: 'set', path: ['n'], value }));
  assert.throws(
    () =>
      applyPatches(base, batch, {
        authorize(patch) {
          seen.push(patch.value);
          if (patch.value === 2) throw failure;
          return true;
        },
      }),
    (e) => e === failure,
  );
  assert.deepEqual(seen, [1, 2]);
  assert.equal(base.n, 0);
  assert.equal(applyPatches(base, batch).n, 3);
});

test('recipes can repair a draft cycle or an oversized result before finalization', () => {
  const engine = createCow({ maxNodes: 3 });
  const base = engine.snapshot({ n: 1 });
  const next = engine.produce(base, (d) => {
    d.child = d;
    delete d.child;
    d.items = [1, 2];
    delete d.items;
    d.n++;
  });
  assert.equal(next.n, 2);
  assert.throws(
    () =>
      engine.produce(base, (d) => {
        d.child = d;
      }),
    err('CYCLE'),
  );
  assert.throws(
    () =>
      engine.produce(base, (d) => {
        d.items = [1, 2];
      }),
    err('LIMIT'),
  );
  assert.equal(base.n, 1);
});
