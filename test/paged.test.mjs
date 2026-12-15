import { test } from 'vite-plus/test';
import assert from 'node:assert/strict';
import { createCow, createPagedSequence as sequence } from '../dist/index.mjs';

test('paged reads, writes and flat output preserve ownership and no-op identity', () => {
  const frozen = createCow({ autoFreeze: true });
  const item = { n: 1 };
  const raw = Array(257).fill(item);
  const base = frozen.createPagedSequence(raw);
  item.n++;
  assert.equal(base.get(256).n, 1);
  assert.equal(base.get(0), base.get(256));
  assert.equal(base.set(255, base.get(0)), base);
  assert.equal(base.splice(128, 1, [base.get(0)]), base);
  assert.equal(base.applyPatches([]), base);
  const change = base.setWithPatches(128, [undefined, -0]);
  const replay = base.applyPatches(change.patches);
  assert.deepEqual(replay.toArray(), change.state.toArray());
  assert.deepEqual(replay.applyPatches(change.inversePatches).toArray(), base.toArray());
  const flat = change.state.toArray();
  assert.ok(Object.isFrozen(flat) && Object.isFrozen(flat[128]) && Object.isFrozen(flat[0]));
  assert.equal(flat[256], base.get(256));
  assert.equal(change.state.length, 257);
  assert.deepEqual(change.patches[0].path, [1, 0]);
});

test('paged splices and both replay directions match a flat model across boundaries', () => {
  let seed = 41;
  const random = (n) => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) % n;
  let model = Array.from({ length: 391 }, (_, i) => i);
  let base = sequence(model);
  const check = (at, count, items) => {
    const next = model.toSpliced(at, count, ...items);
    const change = base.spliceWithPatches(at, count, items);
    assert.deepEqual(base.splice(at, count, items).toArray(), next);
    const replay = base.applyPatches(change.patches);
    assert.deepEqual(replay.toArray(), next);
    assert.deepEqual(change.state.toArray(), next);
    assert.deepEqual(replay.applyPatches(change.inversePatches).toArray(), model);
    assert.deepEqual(base.toArray(), model);
    base = change.state;
    model = next;
  };
  check(127, 2, [-1, -2]);
  check(127, 1, Array(129).fill(5));
  check(127, 128, []);
  check(128, model.length - 128, []);
  check(128, 0, [6]);
  check(0, model.length, []);
  check(0, 0, Array(257).fill(9));
  for (let i = 0; i < 80; i++) {
    const at = random(model.length + 1);
    check(
      at,
      random(Math.min(model.length - at, 150) + 1),
      Array.from({ length: random(130) }, () => random(1000)),
    );
  }
});

test('invalid input, ranges and patch batches leave published pages intact', () => {
  const base = sequence(Array(129).fill(1));
  assert.throws(() => sequence({ length: 0 }));
  let reads = 0;
  const accessor = Object.defineProperty([0], 0, {
    get() {
      reads++;
      return 0;
    },
  });
  for (const raw of [accessor, Array(1)]) {
    assert.throws(() => sequence(raw));
    assert.throws(() => base.splice(127, 1, raw));
  }
  assert.equal(reads, 0);
  for (const i of [-0, -1, 0.1, 129, NaN, '0']) {
    assert.throws(() => base.get(i), RangeError);
    assert.throws(() => base.set(i, 2), RangeError);
  }
  assert.throws(() => base.splice(128, 2, []), RangeError);
  const first = { op: 'set', path: [0, 0], value: 7 };
  for (const value of [1, [], [1], Array(129).fill(1)]) {
    assert.throws(() => base.applyPatches([first, { op: 'set', path: [0], value }]));
  }
  assert.throws(() => base.applyPatches([first], { authorize: () => false }));
  assert.equal(base.get(0), 1);
  // A well-formed directory can still exceed the flat API's logical length limit.
  const full = Array(128).fill(0);
  assert.throws(
    () => sequence([]).applyPatches([{ op: 'splice', path: [], index: 0, deleteCount: 0, items: Array(782).fill(full) }]),
    (e) => e.code === 'LIMIT',
  );
});

test('root replacement during page replay verifies the complete layout before publishing', () => {
  const base = sequence([1, 2]);
  const root = (value) => [{ op: 'replaceRoot', path: [], value }];
  assert.deepEqual(base.applyPatches(root([[3]])).toArray(), [3]);
  for (const invalid of [{}, { length: 0 }, [null], [[1], [2]]]) {
    assert.throws(
      () => base.applyPatches(root(invalid)),
      (e) => e.code === 'PATCH',
    );
    assert.deepEqual(base.toArray(), [1, 2]);
  }
});

test('paged replay reads later page edits before calling policy', () => {
  const base = sequence([1, 2]);
  const first = { op: 'set', path: [0, 0], value: 3 };
  const last = { op: 'set', path: [0, 1], value: 4 };
  let calls = 0;
  const options = {
    authorize() {
      calls++;
      last.value = 9;
      return true;
    },
  };
  assert.throws(() => base.applyPatches([first, { ...last, extra: 0 }], options), { code: 'PATCH' });
  assert.equal(calls, 0);
  assert.deepEqual(base.applyPatches([first, last], options).toArray(), [3, 4]);
  assert.equal(calls, 2);
  assert.deepEqual(base.toArray(), [1, 2]);
});

test('changed page directories spend the remaining replay budget once per inspected page', () => {
  // Thirty owned-root replacements cost 274 units in native replay. The
  // first 128-element page and the one-element tail each need one more check.
  for (const limit of [274, 275, 276]) {
    const cow = createCow({ maxOperations: limit });
    const empty = cow.createPagedSequence([]);
    const full = cow.snapshot(Array(128).fill(1));
    const pages = cow.snapshot([full, [2]]);
    const replace = { op: 'replaceRoot', path: [], value: pages };
    const batch = Array(30).fill(replace);
    assert.equal(cow.applyPatches(cow.snapshot([]), batch), pages);
    const verified = empty.applyPatches([replace]);
    // The identical root has already passed layout validation.
    assert.equal(verified.applyPatches(batch), verified);
    if (limit < 276) assert.throws(() => empty.applyPatches(batch), { code: 'LIMIT' });
    else assert.equal(empty.applyPatches(batch).get(128), 2);
    assert.equal(empty.length, 0);
    assert.equal(verified.length, 129);
  }
});

test('paged replay calls the schema once only after the candidate has a valid layout', () => {
  const base = createCow({ maxArrayLength: 200 }).createPagedSequence([]);
  const seen = [];
  const schema = {
    '~standard': {
      version: 1,
      vendor: 'test',
      validate(value) {
        seen.push(value);
        return { value };
      },
    },
  };
  const replay = (value) => base.applyPatches([{ op: 'replaceRoot', path: [], value }], { schema });
  for (const value of [{ broken: true }, [[]], [[1], [2]], [Array(129).fill(1)]]) {
    assert.throws(() => replay(value), { code: 'PATCH' });
  }
  assert.throws(() => replay([Array(128).fill(1), Array(100).fill(2)]), { code: 'LIMIT' });
  assert.equal(seen.length, 0);
  assert.equal(base.applyPatches([], { schema }), base);
  assert.deepEqual(replay([[1]]).toArray(), [1]);
  assert.deepEqual(seen, [[], [[1]]]);
});

test('paged flatten charges exactly one operation per logical element', () => {
  for (const limit of [2047, 2048]) {
    const cow = createCow({ maxOperations: limit });
    const page = cow.snapshot(Array(128).fill(1));
    const pages = cow.snapshot(Array(16).fill(page));
    const seq = cow.createPagedSequence([]).applyPatches([{ op: 'replaceRoot', path: [], value: pages }]);
    assert.equal(seq.get(2047), 1);
    if (limit === 2047) assert.throws(() => seq.toArray(), { code: 'LIMIT' });
    else assert.equal(seq.toArray().length, 2048);
  }
});
