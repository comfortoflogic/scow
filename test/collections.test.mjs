import { test } from 'vite-plus/test';
import assert from 'node:assert/strict';
import { createCow, createImmutableMap, createImmutableSet, snapshot } from '../dist/index.mjs';

test('ordered member edits preserve untouched identities and every prior version', () => {
  const frozen = createCow({ autoFreeze: true });
  const keys = Array.from({ length: 65 }, (_, i) => frozen.snapshot({ i, nested: { n: 0 } }));
  const original = frozen.createImmutableSet().withMutations((edit) => {
    for (const key of keys) edit.add(key);
  });
  let version = original;
  const expected = [...keys];
  for (const index of [0, 32, 64, 0]) {
    const member = expected[index];
    let escaped;
    const next = version.updateMember(member, (d) => {
      escaped = d.nested;
      d.nested.n++;
    });
    assert.throws(() => escaped.n, TypeError);
    const output = [...next];
    assert.equal(output.length, expected.length);
    assert.ok(Object.isFrozen(output[index].nested));
    assert.equal(output[index].nested.n, member.nested.n + 1);
    assert.equal(next.has(member), false);
    assert.equal(version.has(member), true);
    assert.equal(next.has(output[index]), true);
    for (let i = 0; i < expected.length; i++) if (i !== index) assert.equal(output[i], expected[i]);
    expected[index] = output[index];
    version = next;
  }
  assert.deepEqual([...original], keys);
  assert.deepEqual([...version.values()], expected);
  assert.deepEqual([...version.keys()], expected);
  assert.ok([...version.entries()].every(([a, b], i) => a === expected[i] && b === a));
  const visited = [];
  version.forEach(function (value, key, receiver) {
    assert.equal(this, visited);
    assert.equal(value, key);
    assert.equal(receiver, version);
    visited.push(value);
  }, visited);
  assert.deepEqual(visited, expected);
  assert.equal(
    version.updateMember(keys[0], () => {
      assert.fail('absent member');
    }),
    version,
  );
  assert.equal(
    original.updateMember(keys[0], (d) => {
      d.i++;
      d.i--;
    }),
    original,
  );
});

test('Set forEach calls the function even when it shadows Function.prototype.call', () => {
  const member = snapshot({ id: 1 });
  const callback = function (value, key, receiver) {
    assert.equal(value, key);
    assert.equal(receiver, this.set);
    this.visited.push(value);
  };
  Object.defineProperty(callback, 'call', { get: () => assert.fail('unexpected property read') });
  for (const set of [new Set([member, 2]), createImmutableSet().add(member).add(2)]) {
    const ctx = { set, visited: [] };
    set.forEach(callback, ctx);
    assert.deepEqual(ctx.visited, [member, 2]);
  }
});

test('failed member edits revoke drafts and leave membership intact', () => {
  const engine = createCow({ maxNodes: 4 });
  const member = engine.snapshot({ n: 0 });
  const set = engine.createImmutableSet().add(member).add(null);
  let draft;
  assert.throws(
    () =>
      set.updateMember(member, (d) => {
        draft = d;
        d.extra = 1;
      }),
    { code: 'LIMIT' },
  );
  assert.throws(() => draft.n, TypeError);
  assert.throws(() => set.updateMember(snapshot({ n: 0 }), () => {}), { code: 'OWNERSHIP' });
  const abort = new AbortController();
  assert.throws(
    () =>
      set.updateMember(
        member,
        (d) => {
          d.n++;
          abort.abort();
        },
        { signal: abort.signal },
      ),
    { code: 'CANCELLED' },
  );
  assert.throws(
    () =>
      set.updateMember(
        member,
        () => {
          assert.fail('cancelled recipe');
        },
        { signal: abort.signal },
      ),
    { code: 'CANCELLED' },
  );
  assert.deepEqual([...set], [member, null]);
  assert.equal(member.n, 0);
});

test('map and set preserve native insertion order and object key identity across versions', () => {
  const frozen = createCow({ autoFreeze: true });
  const x = frozen.snapshot({ id: 1 }),
    y = frozen.snapshot({ id: 1 });
  const raw = { values: [1] };
  const blank = frozen.createImmutableMap();
  const a = blank.withMutations((m) => {
    m.set(x, raw);
    m.set('x', 2);
    m.set(y, 3);
    m.set(undefined, undefined);
    m.set(-0, 'zero');
  });
  raw.values[0] = 2;
  const b = a.delete('x').set('x', 4);
  assert.equal(blank.size, 0);
  assert.deepEqual(
    [...a].map(([key]) => key),
    [x, 'x', y, undefined, 0],
  );
  assert.deepEqual(
    [...b].map(([key]) => key),
    [x, y, undefined, 0, 'x'],
  );
  assert.equal(b.get(x), a.get(x));
  assert.equal(b.get(x).values[0], 1);
  assert.ok(Object.isFrozen(b.get(x).values));
  assert.equal(b.has(undefined), true);
  assert.equal(b.get(0), 'zero');
  assert.equal(b.set(y, 3), b);
  assert.equal(b.delete('missing'), b);
  assert.throws(() => b.set({}, 1), { code: 'OWNERSHIP' });
  assert.throws(() => b.has(createCow().snapshot({})), { code: 'OWNERSHIP' });

  const set = frozen.createImmutableSet().withMutations((s) => {
    s.add(x);
    s.add(y);
    s.add(-0);
  });
  assert.equal(set.add(x), set);
  assert.deepEqual([...set.delete(x).add(x)], [y, 0, x]);
  assert.throws(() => frozen.snapshot(set), { code: 'TYPE' });
  assert.throws(() => frozen.snapshot(new Map()), { code: 'TYPE' });
  assert.throws(() => frozen.snapshot(new Set()), { code: 'TYPE' });
});

test('collection transactions are synchronous, atomic, bounded and revoke retained editors', () => {
  const cow = createCow({ maxObjectKeys: 3 });
  const map = cow.createImmutableMap().set('a', 1);
  let held;
  assert.throws(
    () =>
      map.withMutations((m) => {
        held = m;
        m.set('b', 2);
        m.set('c', 3);
        m.set('d', 4);
      }),
    { code: 'LIMIT' },
  );
  assert.throws(() => held.set('b', 2), { code: 'DRAFT' });
  assert.deepEqual([...map], [['a', 1]]);
  assert.throws(() => map.withMutations(async () => {}), { code: 'RECIPE' });
  assert.throws(() => map.set('b', 2, { signal: { aborted: true } }), { code: 'CANCELLED' });
  const ctrl = new AbortController();
  assert.throws(
    () =>
      map.withMutations(
        (m) => {
          m.set('b', 2);
          ctrl.abort();
        },
        { signal: ctrl.signal },
      ),
    { code: 'CANCELLED' },
  );
  const good = map.withMutations((m) => {
    held = m;
    m.set('b', 2);
  });
  assert.equal(good.size, 2);
  assert.throws(() => held.delete('a'), { code: 'DRAFT' });
});

test('compressed hash trie and ordered links agree with native Map through random updates and collisions', () => {
  let map = createImmutableMap();
  const ref = new Map(),
    versions = [];
  let seed = 41;
  const next = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0);
  // 0 hashes to zero. Null and the string "null" are distinct keys. Keys with
  // shared low bits force deep branches, removal and singleton promotion.
  const keys = [
    0,
    -0,
    null,
    'null',
    undefined,
    'undefined',
    true,
    'true',
    false,
    'false',
    ...Array.from({ length: 300 }, (_, i) => i * 1024),
  ];
  for (let i = 0; i < 2500; i++) {
    const key = keys[next() % keys.length];
    if (next() % 9 < 4) {
      map = map.delete(key);
      ref.delete(key);
    } else {
      map = map.set(key, i);
      ref.set(key, i);
    }
    if (i % 173 === 0) versions.push([map, [...ref]]);
  }
  for (const [held, entries] of [...versions, [map, [...ref]]]) {
    assert.equal(held.size, entries.length);
    assert.deepEqual([...held], entries);
    for (const [key, value] of entries) assert.equal(held.get(key), value);
  }
});

test('distinct string keys with an identical full hash survive deletion and reinsertion', () => {
  const keys = ['7fb0b3', 'yuupo0'];
  const map = createImmutableMap().set(keys[0], 1).set(keys[1], 2);
  assert.deepEqual(
    [...map],
    [
      [keys[0], 1],
      [keys[1], 2],
    ],
  );
  assert.deepEqual(
    [...map.delete(keys[0]).set(keys[0], 3)],
    [
      [keys[1], 2],
      [keys[0], 3],
    ],
  );
  assert.equal(map.get(keys[0]), 1);
});

test('cancelled collection edits fail before inspecting a recipe', () => {
  const signal = AbortSignal.abort();
  for (const collection of [createImmutableMap(), createImmutableSet()]) {
    for (const recipe of [null, async () => {}, () => assert.fail('cancelled callback ran')]) {
      assert.throws(() => collection.withMutations(recipe, { signal }), { code: 'CANCELLED' });
    }
    assert.throws(() => collection.withMutations(null), { code: 'RECIPE' });
  }
});
