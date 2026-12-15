import { test } from 'vite-plus/test';
import assert from 'node:assert/strict';
import { createCow, createPersistentVector } from '../dist/index.mjs';

test('relaxed vector splits, joins and unaligned splices preserve old values and references', () => {
  const values = Array.from({ length: 3301 }, (_, n) => ({ n }));
  const old = createPersistentVector(values);
  const a = old.slice(17, 1073),
    b = old.slice(2133, 3298);
  const joined = b.concat(a);
  assert.equal(joined.length, b.length + a.length);
  for (let i = 0; i < joined.length; i++) assert.equal(joined.get(i), i < b.length ? old.get(i + 2133) : old.get(17 + i - b.length));
  const next = joined.splice(10, 1026, [{ n: -1 }]);
  assert.deepEqual(
    next.toArray().map((r) => r.n),
    [
      ...joined
        .toArray()
        .map((r) => r.n)
        .slice(0, 10),
      -1,
      ...joined
        .toArray()
        .slice(1036)
        .map((r) => r.n),
    ],
  );
  assert.equal(next.get(11), joined.get(1036));
  assert.equal(old.slice(0, old.length), old);
  assert.equal(old.set(1, old.get(1)), old);
  assert.throws(() => old.concat(createCow().createPersistentVector([])), { code: 'OWNERSHIP' });
});

test('random structural edits and transient point writes agree with a flat array across versions', () => {
  let seq = createPersistentVector([]),
    model = [],
    seed = 127;
  const next = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0);
  const held = [];
  for (let i = 0; i < 800; i++) {
    const pos = next() % (model.length + 1);
    const count = next() % (Math.min(33, model.length - pos) + 1);
    const items = Array.from({ length: next() % 35 }, next);
    seq = seq.splice(pos, count, items);
    model.splice(pos, count, ...items);
    if (model.length && i % 7 === 0) {
      seq = seq.withMutations((d) => {
        for (let j = 0; j < 17; j++) {
          const index = next() % model.length,
            value = next();
          d.set(index, value);
          model[index] = value;
        }
      });
    }
    if (i % 40 === 0) held.push([seq, model.slice()]);
    assert.deepEqual(seq.toArray(), model);
  }
  for (const [v, expected] of held) assert.deepEqual(v.toArray(), expected);
});

test('self-concatenation retains independent occurrences through a transient write', () => {
  const base = createPersistentVector(Array.from({ length: 1024 }, (_, n) => n));
  const doubled = base.concat(base);
  let held;
  const edited = doubled.withMutations((d) => {
    held = d.set;
    d.set(99, -1);
    d.set(100, -2);
  });
  assert.equal(edited.get(99), -1);
  assert.equal(edited.get(1123), 99);
  assert.equal(doubled.get(99), 99);
  assert.throws(() => held(99, 2), { code: 'DRAFT' });
  assert.throws(() => base.get(-1), RangeError);
  const cow = createCow({ maxNodes: 10 });
  const a = cow.createPersistentVector([1, 2, 3, 4, 5]);
  assert.throws(() => a.concat(a), { code: 'LIMIT' });
});

test('slices across repeated joins keep every non-root node at least half full', async () => {
  const { fromValues, cut, concat, at } = await import('../src/vector-tree.ts');
  const { Store, getLimits, Budget } = await import('../src/data.ts');
  const limits = getLimits();
  const store = new Store(limits);
  const ctx = () => ({ store, owner: {}, budget: new Budget(limits) });
  function check(node, root = true) {
    const count = node.children?.length ?? node.length;
    assert.ok(count <= 32 && (root ? !node.children || count >= 2 : count >= 16));
    let end = 0;
    for (const [i, child] of (node.children ?? []).entries()) {
      check(child, false);
      assert.equal(child.height + 1, node.height);
      assert.equal(node.ends[i], (end += child.length));
    }
    if (node.children) assert.equal(end, node.length);
  }
  const initial = Array.from({ length: 50 }, (_, i) => i);
  let root = cut(fromValues(initial, ctx()), 15, 50, ctx());
  let expected = initial.slice(15);
  for (let i = 0; i < 80; i++) {
    for (let j = 0; j < 5; j++) {
      root = concat(root, root, ctx());
      expected = expected.concat(expected);
      check(root);
    }
    const start = 560 + (i % 31);
    root = cut(root, start, start + 35, ctx());
    expected = expected.slice(start, start + 35);
    check(root);
    for (let j = 0; j < 35; j++) assert.equal(at(root, j, new Budget(getLimits({ maxOperations: 2 }))), expected[j]);
  }
});
