import { test } from 'vite-plus/test';
import assert from 'node:assert/strict';
import { createCow } from '../dist/index.mjs';
const admit = (cow, v) => cow.create(v, () => {});
const wire = (p) => JSON.parse(JSON.stringify(p));

test('Map admission copies keys and values together; draft values edit independently of keys', () => {
  const cow = createCow({ autoFreeze: true }),
    raw = { id: 1 };
  const m = cow.create(new Map([[raw, raw]]), (d) => {
    const [key] = d.keys();
    assert.ok(d.has(raw) && d.has(key) && Object.isFrozen(key));
    d.get(raw).id = 2;
  });
  raw.id = 5;
  const [key] = m.keys();
  assert.equal(key.id, 1);
  assert.equal(m.get(key).id, 2);
  assert.equal(m.has(raw), false);
  assert.throws(() => cow.snapshot({ m }), { code: 'TYPE' });
  assert.throws(() => Map.prototype.set.call(m, key, 9), TypeError);
  assert.ok(Object.isFrozen(m) && Object.isFrozen(m.get(key)));
  assert.equal(
    cow.produce(m, (d) => {
      d.get(key).id = 2;
    }),
    m,
  );
});
test('Map get resolves stored undefined, misses and reinsertions throughout a recipe', () => {
  const cow = createCow();
  const base = admit(
    cow,
    new Map([
      ['leaf', { n: 1 }],
      ['empty', undefined],
    ]),
  );
  const result = cow.produce(base, (d) => {
    const expect = (key, present, value) => {
      assert.equal(d.has(key), present);
      assert.equal(d.get(key), value);
    };
    expect('absent', false, undefined);
    expect('empty', true, undefined);
    const old = d.get('leaf');
    d.set('leaf', undefined);
    expect('leaf', true, undefined);
    d.delete('leaf');
    expect('leaf', false, undefined);
    d.set('leaf', 0);
    expect('leaf', true, 0);
    d.clear();
    expect('leaf', false, undefined);
    expect('empty', false, undefined);
    d.set('leaf', undefined);
    expect('leaf', true, undefined);
    d.set('leaf', { n: 2 });
    old.n = 9;
    const current = d.get('leaf');
    expect('leaf', true, current);
    assert.equal(current.n, 2);
    current.n++;
  });
  assert.equal(base.get('leaf').n, 1);
  assert.equal(result.get('leaf').n, 3);
  assert.equal(result.size, 1);
});
test('Map methods preserve live insertion order, close iterators and revoke detached children', () => {
  const cow = createCow(),
    base = admit(
      cow,
      new Map([
        [0, { x: 1 }],
        [1, { x: 2 }],
      ]),
    );
  let it, removed, get;
  const next = cow.produce(base, (d) => {
    it = d.entries();
    removed = it.next().value[1];
    get = d.get;
    d.delete(0);
    removed.x++;
    d.set(1, { x: 3 }).set(0, { x: 4 });
    assert.deepEqual(it.next().value[0], 1);
    d.clear();
    d.set(2, removed);
    assert.equal(it.next().value[0], 2);
    d.forEach((v, k, m) => {
      assert.equal(m, d);
      assert.equal(k, 2);
      v.x++;
    });
  });
  assert.deepEqual([...next.keys()], [2]);
  assert.equal(next.get(2).x, 3);
  assert.equal(base.get(0).x, 1);
  for (const read of [() => removed.x, () => it.next(), () => get(0)]) assert.throws(read);
});
test('Map reads follow replacements and reinsertions during live traversal', () => {
  const fresh = () =>
    new Map([
      [0, { n: 0 }],
      [1, { n: 1 }],
      [2, { n: 2 }],
      [3, { n: 3 }],
    ]);
  const visit = (map, method) => {
    const seen = [];
    const receiver = {};
    function record(value, key, source) {
      assert.equal(source, map);
      assert.equal(value, map.get(key));
      seen.push([key, value?.n]);
      switch (seen.length) {
        case 1:
          map.set(1, undefined);
          map.delete(2);
          map.set(2, { n: 20 });
          break;
        case 3:
          map.set(2, { n: 21 });
          break;
        case 4:
          map.clear();
          map.set(0, { n: 10 });
      }
    }
    if (method === 'forEach') {
      map.forEach(function (value, key, source) {
        assert.equal(this, receiver);
        record(value, key, source);
      }, receiver);
    } else {
      // Independent cursors let values() check the same key as entries().
      const keys = map.keys();
      for (const item of map[method]()) {
        const key = keys.next().value;
        if (method === 'entries') assert.equal(item[0], key);
        record(method === 'values' ? item : item[1], key, map);
      }
      assert.ok(keys.next().done);
    }
    return seen;
  };
  for (const method of ['forEach', 'values', 'entries']) {
    const expected = visit(fresh(), method);
    assert.deepEqual(expected, [
      [0, 0],
      [1, undefined],
      [3, 3],
      [2, 21],
      [0, 10],
    ]);
    const result = createCow().create(fresh(), (draft) => {
      assert.deepEqual(visit(draft, method), expected);
    });
    assert.deepEqual([...result.keys()], [0]);
    assert.equal(result.get(0).n, 10);
  }
});
test('Map entry pairs belong to the caller and suspended iterators observe cancellation', () => {
  const cow = createCow();
  const base = admit(
    cow,
    new Map([
      [0, 0],
      [1, 1],
    ]),
  );
  const signal = { aborted: false };
  assert.throws(
    () =>
      cow.produce(
        base,
        (draft) => {
          draft.set(2, 2).set(3, 3);
          const retained = draft.entries();
          const pairs = [retained.next().value, retained.next().value, retained.next().value];
          for (let i = 0; i < pairs.length; i++) {
            assert.deepEqual(pairs[i], [i, i]);
            pairs[i][0] = pairs[i][1] = -1;
            assert.equal(draft.get(i), i);
          }
          signal.aborted = true;
          assert.throws(() => retained.next(), { code: 'CANCELLED' });
        },
        { signal },
      ),
    { code: 'CANCELLED' },
  );
  assert.deepEqual(
    [...base],
    [
      [0, 0],
      [1, 1],
    ],
  );
});
test('Map forward and inverse patches address positions on independent object keys', () => {
  const sender = createCow(),
    receiver = createCow();
  const fresh = () =>
    new Map([
      [{ id: 1 }, { n: 1, stable: { x: 1 } }],
      [{ id: 1 }, { n: 2 }],
      [null, { n: 3 }],
    ]);
  const base = admit(sender, fresh()),
    remote = admit(receiver, fresh());
  const change = sender.produceWithPatches(base, (d) => {
    const [a, b] = d.keys();
    d.get(a).n = 4;
    d.delete(b);
    d.set({ id: 9 }, { n: 5 });
  });
  const next = receiver.applyPatches(remote, wire(change.patches));
  const [key] = remote.keys();
  assert.equal(next.keys().next().value, key);
  assert.equal(next.get(key).stable, remote.get(key).stable);
  const plain = (m) => JSON.stringify([...m]);
  assert.equal(plain(next), plain(change.state));
  assert.equal(plain(receiver.applyPatches(next, wire(change.inversePatches))), plain(remote));
});
test('Map and Set markers preserve nested collections and respect logical array limits', () => {
  const c = createCow({ maxArrayLength: 1 });
  const map = admit(c, new Map([[new Set([1]), new Map([[1, { maps: 1 }]])]]));
  const plain = c.snapshot({}),
    patch = c.diff(plain, map),
    next = c.applyPatches(plain, wire(patch));
  const [k] = next.keys();
  assert.ok(k.has(1));
  assert.equal(next.get(k).get(1).maps, 1);
  const undone = c.applyPatches(next, c.diff(map, plain));
  assert.deepEqual(Object.keys(undone), []);
  assert.throws(() => c.applyPatches(plain, [{ op: 'replaceRoot', path: [], maps: [[0]], value: [[], []] }]), { code: 'LIMIT' });
});
test('Map rejects cycles, active draft keys, invalid patches and cancellation without publishing', () => {
  const c = createCow(),
    bad = new Map();
  bad.set(bad, 0);
  assert.throws(() => admit(c, bad), { code: 'CYCLE' });
  const base = admit(c, new Map([[0, { n: 1 }]]));
  assert.throws(
    () =>
      c.produce(base, (d) => {
        d.set(d.get(0), 3);
      }),
    { code: 'DRAFT' },
  );
  assert.throws(
    () =>
      c.produce(base, (d) => {
        d.set(0, d);
      }),
    { code: 'CYCLE' },
  );
  const signal = { aborted: false };
  assert.throws(
    () =>
      c.produce(
        base,
        (d) => {
          d.set(1, 2);
          signal.aborted = true;
        },
        { signal },
      ),
    { code: 'CANCELLED' },
  );
  for (const items of [[2], [1, 1, 1, 2], [0, 2]])
    assert.throws(() => c.applyPatches(base, [{ op: 'mapSplice', path: [], index: 1, deleteCount: 0, items }]), { code: 'PATCH' });
  let called = false;
  assert.throws(
    () =>
      c.applyPatches(base, [{ op: 'replaceRoot', path: [], maps: [[]], value: [1, 2, 1, 3] }], {
        authorize: () => {
          called = true;
          return true;
        },
      }),
    { code: 'PATCH' },
  );
  assert.equal(called, false);
  assert.equal(base.get(0).n, 1);
});

test('mixed edits preserve insertion order and detached replay across 100 batches', () => {
  const local = createCow(),
    other = createCow();
  let seed = 341,
    native = new Map(),
    state = admit(local, native),
    replica = admit(other, native);
  const draw = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) >>> 8;
  const plain = (m) => Array.from(m, ([key, v]) => [key, { n: v.n }]);
  for (let i = 0; i < 100; i++) {
    const actions = Array.from({ length: 6 }, () => [draw() % 7, draw() % 13, draw() % 80]);
    const edit = (m) => {
      for (const [op, k, n] of actions) {
        if (op < 2) m.set(k, { n });
        else if (op === 2) m.delete(k);
        else if (op === 3 && m.has(k)) m.get(k).n++;
        else if (op === 4 && m.has(k)) {
          const v = m.get(k);
          m.delete(k);
          m.set(k, v);
        } else if (op === 5 && n === 0) m.clear();
        else if (m.has(k)) m.set(k, m.get(k));
      }
    };
    const before = plain(native);
    edit(native);
    const change = local.produceWithPatches(state, edit);
    const result = other.applyPatches(replica, wire(change.patches));
    assert.deepEqual(plain(state), before);
    assert.deepEqual(plain(result), plain(native));
    assert.deepEqual(plain(change.state), plain(native));
    assert.deepEqual(plain(other.applyPatches(result, wire(change.inversePatches))), before);
    replica = result;
    state = change.state;
  }
});

test('Map batch metadata accounts for keys, reverted order and final value sizes', () => {
  const cow = createCow({ maxNodes: 9, maxArrayLength: 4 });
  const base = admit(
    cow,
    new Map([
      ['a', [1, 2]],
      ['b', []],
    ]),
  );
  const next = cow.produce(base, (d) => {
    d.set('b', [1, 2, 3, 4]);
    d.set('a', []);
  });
  assert.deepEqual(next.get('b'), [1, 2, 3, 4]);
  assert.throws(
    () =>
      cow.produce(next, (d) => {
        d.get('a').push(9, 8);
      }),
    { code: 'LIMIT' },
  );
  const restored = cow.produce(next, (d) => {
    const tail = d.get('b');
    d.delete('b');
    d.set('b', tail);
  });
  assert.equal(restored, next);
  const k = { id: 1 };
  const aliases = cow.create({ a: new Map(), b: new Map() }, (d) => {
    d.a.set(k, 0);
    d.b.set(k, 1);
  });
  assert.equal([...aliases.a.keys()][0], [...aliases.b.keys()][0]);
});

test('existing Map values keep independent links through a hash collision and a later membership edit', () => {
  const cow = createCow();
  // These two strings have the same 32-bit collection hash. The entries
  // initially share a value, but editing one occurrence must leave the other alone.
  const shared = { n: 1 };
  const base = admit(
    cow,
    new Map([
      ['Aa', shared],
      ['middle', 4],
      ['BB', shared],
    ]),
  );
  const changed = cow.produceWithPatches(base, (d) => {
    d.get('Aa').n++;
    d.set('BB', undefined);
  });
  assert.deepEqual([...changed.state.keys()], ['Aa', 'middle', 'BB']);
  assert.equal(changed.state.get('Aa').n, 2);
  assert.ok(changed.state.has('BB'));
  assert.equal(changed.state.get('BB'), undefined);
  assert.equal(base.get('Aa'), base.get('BB'));
  assert.equal(base.get('Aa').n, 1);
  const mixed = cow.produce(changed.state, (d) => {
    d.delete('middle');
    d.get('Aa').n++;
    d.set('middle', 5);
  });
  assert.deepEqual([...mixed.keys()], ['Aa', 'BB', 'middle']);
  assert.equal(mixed.get('Aa').n, 3);
  assert.deepEqual([...cow.applyPatches(changed.state, changed.inversePatches)], [...base]);
});

test('value-only Map commits check final string units and depth before publication', () => {
  const cow = createCow({ maxDepth: 2, maxStringUnits: 3 });
  const base = admit(
    cow,
    new Map([
      [0, 'ab'],
      [1, 'c'],
    ]),
  );
  const next = cow.produce(base, (d) => {
    d.set(1, 'abc'); // Temporarily exceeds the aggregate limit until the next write.
    d.set(0, '');
  });
  assert.deepEqual(
    [...next],
    [
      [0, ''],
      [1, 'abc'],
    ],
  );
  // The key set is unchanged in both failures. The old version remains usable.
  for (const value of ['z', [[0]]]) {
    assert.throws(
      () =>
        cow.produce(next, (d) => {
          d.set(0, value);
        }),
      { code: 'LIMIT' },
    );
    assert.deepEqual(
      [...next],
      [
        [0, ''],
        [1, 'abc'],
      ],
    );
  }
});

test('exhausting a budget while committing Map values preserves the previous root and revokes the draft', () => {
  for (const limit of ['maxAllocationSlots', 'maxOperations']) {
    const cow = createCow({ [limit]: 128 });
    let base = admit(cow, new Map());
    // Each append has its own budget. One transaction can stage all sixteen
    // replacements, but cannot publish them together within this allowance.
    for (let i = 0; i < 16; i++)
      base = cow.produce(base, (d) => {
        d.set(i, i);
      });
    let recipeFinished = false,
      held;
    assert.throws(
      () =>
        cow.produce(base, (d) => {
          held = d;
          for (let i = 0; i < 16; i++) d.set(i, -i - 1);
          recipeFinished = true;
        }),
      { code: 'LIMIT' },
    );
    assert.ok(recipeFinished);
    assert.throws(() => held.get(0));
    for (let i = 0; i < 16; i++) assert.equal(base.get(i), i);
    const next = cow.produce(base, (d) => {
      d.set(0, -1);
    });
    assert.equal(next.get(0), -1);
  }
});

test('Map values preserve signed zero and schema checks include keys and values', () => {
  const cow = createCow(),
    base = admit(cow, new Map([[0, 1]]));
  const next = cow.produce(base, (d) => {
    d.set(0, -0);
  });
  assert.ok(Object.is(next.get(-0), -0));
  const schema = (value) => ({ '~standard': { version: 1, vendor: 'test', validate: () => ({ value }) } });
  assert.equal(cow.applyPatches(next, [], { schema: schema(new Map([[0, -0]])) }), next);
  for (const wrong of [new Map([[0, 0]]), new Map([[1, -0]]), {}])
    assert.throws(() => cow.applyPatches(next, [], { schema: schema(wrong) }), { code: 'SCHEMA' });
});

test('dense and sparse Map versions branch independently and replay membership edits in order', () => {
  const cow = createCow();
  const base = admit(cow, new Map(Array.from({ length: 96 }, (_, key) => [key, { n: key }])));
  const batch = (draft) => {
    for (let key = 0; key < 48; key++) draft.get(key).n++;
  };
  const first = cow.produce(base, batch);
  const sparse = cow.produce(first, (d) => {
    d.get(80).n = 800;
  });
  const second = cow.produce(sparse, batch);
  // A membership edit on the sparse branch must observe its replacement even
  // if another branch has since published a dense batch from the same base.
  const mixed = cow.produceWithPatches(sparse, (d) => {
    d.delete(80);
    d.set(80, undefined);
    d.delete(3);
  });
  // The transport must preserve undefined as a distinct stored value.
  const replay = cow.applyPatches(sparse, structuredClone(mixed.patches));
  const undone = cow.applyPatches(mixed.state, structuredClone(mixed.inversePatches));
  assert.deepEqual([...replay], [...mixed.state]);
  assert.deepEqual([...undone], [...sparse]);
  assert.equal([...replay.keys()].at(-1), 80);
  assert.ok(replay.has(80) && !replay.has(3));
  assert.equal(replay.get(80), undefined);
  assert.equal(base.get(3).n, 3);
  assert.equal(first.get(3).n, 4);
  assert.equal(second.get(3).n, 5);
  assert.equal(first.get(80), base.get(80));
  assert.equal(second.get(80), sparse.get(80));
  assert.equal(second.get(80).n, 800);
  assert.equal(second.get(95), base.get(95));
  assert.equal(
    cow.produce(first, (d) => {
      batch(d);
      for (let key = 0; key < 48; key++) d.get(key).n--;
    }),
    first,
  );
});

test('deleting complete value pages and reusing slots preserves ordered branches', () => {
  const cow = createCow();
  const base = admit(cow, new Map(Array.from({ length: 128 }, (_, k) => [k, { n: k }])));
  const promoted = cow.produce(base, (d) => {
    for (let k = 0; k < 128; k++) d.get(k).n++;
  });
  const pruned = cow.produce(promoted, (d) => {
    // Drop two full pages, including their sign-bit slots, then reopen holes
    // on either side. An occupied undefined value must survive both branches.
    for (let k = 32; k < 96; k++) d.delete(k);
    d.delete(0);
    d.delete(127);
    d.set(96, undefined);
    for (let k = 128; k < 194; k++) d.set(k, { n: k });
  });
  const edit = (value) =>
    cow.produce(pruned, (d) => {
      for (let k = 128; k < 194; k++) d.get(k).n = value;
    });
  const left = edit(0),
    right = edit(-0);
  assert.deepEqual([...left.keys()], [...pruned.keys()]);
  for (let k = 128; k < 194; k++) {
    assert.equal(left.get(k).n, 0);
    assert.equal(right.get(k).n, -0);
    assert.equal(pruned.get(k).n, k);
  }
  assert.equal(left.get(97), promoted.get(97));
  assert.ok(right.has(96) && right.get(96) === undefined);
  assert.equal(promoted.get(32).n, 33);
  assert.equal(base.get(32).n, 32);
  const emptied = cow.produce(left, (d) => {
    for (const k of d.keys()) d.delete(k);
  });
  assert.equal(emptied.size, 0);
  assert.equal(left.size, 128);
});

test('one commit can edit paged and inline neighbors of a deletion and then append the deleted key', () => {
  const cow = createCow();
  const base = admit(cow, new Map(Array.from({ length: 64 }, (_, k) => [k, { n: k }])));
  const paged = cow.produce(base, (d) => {
    for (let k = 0; k < 32; k++) d.get(k).n++;
  });
  const { state, patches, inversePatches } = cow.produceWithPatches(paged, (d) => {
    // Both neighbors survive, but the removal rewrites their insertion links.
    // The edit at 33 must retain its updated predecessor after 32 moves to the tail.
    d.get(31).n++;
    d.get(33).n++;
    d.delete(32);
    d.set(32, undefined);
  });
  const order = [...paged.keys()].filter((k) => k !== 32).concat(32);
  assert.deepEqual([...state.keys()], order);
  assert.equal(state.get(31).n, 33);
  assert.equal(state.get(33).n, 34);
  assert.equal(state.get(32), undefined);
  assert.equal(state.get(30), paged.get(30));
  assert.deepEqual([...cow.applyPatches(paged, patches)], [...state]);
  assert.deepEqual([...cow.applyPatches(state, inversePatches)], [...paged]);
});

test('one finished draft is shared through Map and record edges, including after a failed sibling transaction', () => {
  const cow = createCow();
  const base = admit(cow, { entry: { score: 1 }, map: new Map(), mirror: null });
  assert.throws(
    () =>
      cow.produce(base, (d) => {
        d.entry.score++;
        d.map.set('entry', d.entry);
        d.map.set('loop', d);
      }),
    { code: 'CYCLE' },
  );
  assert.equal(base.entry.score, 1);
  assert.equal(base.map.size, 0);
  for (const score of [2, 3]) {
    const next = cow.produce(base, (d) => {
      d.entry.score = score;
      d.map.set('first', d.entry);
      d.map.set('second', d.entry);
      d.mirror = d.map;
    });
    assert.equal(next.map, next.mirror);
    assert.equal(next.map.get('first'), next.entry);
    assert.equal(next.map.get('second'), next.entry);
    assert.equal(next.entry.score, score);
  }
});
