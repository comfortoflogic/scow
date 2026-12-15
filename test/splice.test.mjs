import { test } from 'vite-plus/test';
import assert from 'node:assert/strict';
import { applyPatches, createCow, produce, produceWithPatches, snapshot } from '../dist/index.mjs';

test('one removal preserves survivor identities and returns a revocable detached row', () => {
  const shared = { n: 1 };
  const base = snapshot({ rows: [shared, shared, { n: 2 }], saved: null });
  for (const index of [0, 1, 2]) {
    let removed;
    const change = produceWithPatches(base, (d) => {
      [removed] = d.rows.splice(index, 1);
      removed.n += 10;
      d.saved = removed;
    });
    assert.equal(change.state.saved.n, base.rows[index].n + 10);
    assert.deepEqual(
      change.state.rows,
      base.rows.filter((_, i) => i !== index),
    );
    change.state.rows.forEach((row, i) => assert.equal(row, base.rows[i < index ? i : i + 1]));
    assert.throws(() => removed.n, TypeError);
    assert.deepEqual(applyPatches(base, change.patches), change.state);
    assert.deepEqual(applyPatches(change.state, change.inversePatches), base);
  }
  // Putting the removed draft back in its original position can recover the root.
  assert.equal(
    produce(base, (d) => {
      const [row] = d.rows.splice(1, 1);
      d.rows.splice(1, 0, row);
    }),
    base,
  );
});

test('indexed deletion freezes every surviving slot and the length, including an empty result', () => {
  for (const input of [[1], [1, undefined, 3, 4]]) {
    const base = snapshot(input, { autoFreeze: true });
    for (let index = 0; index < base.length; index++) {
      const next = produce(
        base,
        (d) => {
          d.splice(index, 1);
        },
        { autoFreeze: true },
      );
      assert.deepEqual(next, input.toSpliced(index, 1));
      assert.equal(Object.isFrozen(next), true);
      assert.equal(Reflect.set(next, 'length', next.length + 1), false);
      for (let i = 0; i < next.length; i++) {
        assert.deepEqual(Object.getOwnPropertyDescriptor(next, i), {
          value: next[i],
          writable: false,
          enumerable: true,
          configurable: false,
        });
      }
      assert.deepEqual(base, input);
    }
  }
});

test('splice preserves held children, argument coercion and sparse intermediate arrays', () => {
  const base = snapshot([{ n: 0 }, { n: 1 }, { n: 2 }]);
  const after = produce(base, (d) => {
    const held = d[2];
    let conversions = 0;
    const [removed] = d.splice(
      {
        valueOf() {
          conversions++;
          held.n++;
          return 0;
        },
      },
      1,
    );
    assert.equal(conversions, 1);
    assert.equal(removed.n, 0);
    assert.equal(d[1], held);
    delete d[0];
    const holes = d.splice(0, 1);
    assert.equal(holes.length, 1);
    assert.equal(0 in holes, false);
    assert.equal(d[0], held);
  });
  assert.equal(after[0].n, 3);
  assert.equal(base[2].n, 2);
});

test('borrowed splice follows the actual receiver, work limit, cancellation and revocation', () => {
  let method, revoked;
  const root = snapshot([1, 2, 3]);
  produce(root, (d) => {
    revoked = d;
    method = d.splice;
  });
  const plain = [1, 2, 3];
  assert.deepEqual(method.call(plain, 1), [2, 3]);
  assert.deepEqual(method.call(plain, 0, undefined), []);
  assert.deepEqual(plain, [1]);
  assert.throws(() => method.call(revoked, 0, 1), TypeError);

  // Reading shift also registers a receiver. Borrowing splice must still honor its own work policy.
  const cow = createCow({ maxOperations: 180 });
  const base = cow.snapshot(Array.from({ length: 30 }, (_, i) => i));
  assert.throws(
    () =>
      cow.produce(base, (d) => {
        void d.shift;
        method.call(d, 0, 1);
      }),
    { code: 'LIMIT' },
  );
  assert.equal(base.length, 30);
  const c = new AbortController();
  assert.throws(
    () =>
      produce(
        root,
        (d) => {
          void d.splice;
          c.abort();
          method.call(d, 0, 1);
        },
        { signal: c.signal },
      ),
    { code: 'CANCELLED' },
  );
});

test('held drafts on either side of a deletion follow the same rows as native splice', () => {
  const shared = { n: 1 };
  const base = snapshot([shared, { n: 2 }, shared, { n: 4 }, shared]);
  for (const index of [0, 2, 4]) {
    const run = (native) =>
      produceWithPatches(base, (d) => {
        // Read out of order so both the inline child and the overflow cache can move.
        const last = d[4],
          first = d[0],
          middle = d[2];
        const [removed] = native ? Array.prototype.splice.call(d, index, 1) : d.splice(index, 1);
        const held = [first, middle, last];
        assert.equal(removed, held[index / 2]);
        held.forEach((row, i) => {
          if (row !== removed) assert.equal(row, d[2 * i - Number(2 * i > index)]);
          row.n = 10 + i;
        });
        // Reassigning the base object detaches a moved child even after editing it.
        d[0] = base[1];
        d.push(removed);
      });
    const direct = run(false);
    assert.deepEqual(direct, run(true));
    assert.deepEqual(applyPatches(direct.state, direct.inversePatches), base);
  }
  assert.equal(base[0].n, 1);
});

test('one removal preserves exact height, occurrence counts and collection admission', () => {
  const byDepth = createCow({ maxDepth: 4 });
  for (const [input, at, height] of [
    [[[[0]], 1], 0, 1], // Removed the only deepest branch.
    [[1, [[0]], [[2]]], 1, 3], // A later survivor still reaches the old height.
    [[[[0]]], 0, 1], // An empty array has height one.
  ]) {
    let next = byDepth.produce(byDepth.snapshot(input), (d) => {
      d.splice(at, 1);
    });
    for (let n = height; n < 4; n++) next = byDepth.snapshot([next]);
    assert.throws(() => byDepth.snapshot([next]), { code: 'LIMIT' });
  }
  const row = { v: 'xx' };
  const counted = createCow({ maxNodes: 7, maxStringUnits: 6 });
  const kept = counted.produce(counted.snapshot([row, row]), (d) => {
    d.splice(1, 1);
  });
  assert.equal(counted.snapshot([kept, kept])[0], kept);
  assert.throws(() => counted.snapshot([kept, kept, null]), { code: 'LIMIT' });
  assert.throws(() => counted.snapshot([kept, 'xxxx']), { code: 'LIMIT' });

  const cow = createCow();
  const base = cow.create([new Map([[0, 1]]), 2], () => {});
  const withoutMap = cow.produce(base, (d) => {
    d.splice(0, 1);
  });
  assert.equal(cow.snapshot(withoutMap), withoutMap);
  const withMap = cow.produce(base, (d) => {
    d.splice(1, 1);
  });
  assert.throws(() => cow.snapshot(withMap), { code: 'TYPE' });
  const sharedMap = new Map([[1, 2]]);
  const aliases = cow.create([sharedMap, sharedMap], () => {});
  const single = cow.produce(aliases, (d) => {
    d.splice(1, 1);
  });
  assert.throws(() => cow.snapshot(single), { code: 'TYPE' });
  const empty = cow.produce(single, (d) => {
    d.splice(0, 1);
  });
  assert.equal(cow.snapshot(empty), empty);
});

test('a later write or newly read child invalidates single-removal totals', () => {
  const cow = createCow({ maxStringUnits: 5 });
  const base = cow.snapshot(['xx', { v: 'a' }, '']);
  for (const edit of [
    (d) => {
      d[1] = 'xxxxx';
    },
    (d) => {
      d[0].v = 'xxxxx';
    },
    (d) => {
      d.push('xxxxx');
    },
  ]) {
    assert.throws(
      () =>
        cow.produce(base, (d) => {
          d.splice(0, 1);
          edit(d);
        }),
      { code: 'LIMIT' },
    );
    assert.equal(base[1].v, 'a');
  }
});
