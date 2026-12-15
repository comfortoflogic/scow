import { test } from 'vite-plus/test';
import assert from 'node:assert/strict';
import { createCow, produce, snapshot } from '../dist/index.mjs';

test('ordinary drafts expose a stable indexOf wrapper and retain native search results', () => {
  const base = snapshot([undefined, 'card', -0, 'card']);
  const native = Array.prototype.indexOf;
  assert.equal(base.indexOf, native);
  assert.equal(
    produce(base, (d) => {
      assert.notEqual(d.indexOf, native);
      assert.equal(d.indexOf, d.indexOf);
      for (const args of [[], [undefined], ['card'], [0], [NaN], ['absent'], ['card', -1], ['card', Infinity]]) {
        assert.equal(d.indexOf(...args), native.apply(base, args));
      }
    }),
    base,
  );
  for (const [cow, options] of [
    [createCow(), { signal: { aborted: false } }],
    [createCow({ maxAllocationSlots: 1000 }), {}],
  ]) {
    cow.produce(
      cow.snapshot([]),
      (d) => {
        assert.equal(d.indexOf, native);
        assert.equal(d.indexOf(), -1);
      },
      options,
    );
  }
});

test('search sees coerced offsets, holes, buffered writes and nested draft identities', () => {
  const start = snapshot({ ids: ['one', 'two'], rows: [{ id: 'one' }] });
  const result = produce(start, (d) => {
    assert.equal(d.rows.indexOf(d.rows[0]), 0);
    assert.equal(d.rows.indexOf(start.rows[0]), -1);
    assert.equal(
      d.ids.indexOf('two', {
        valueOf() {
          d.ids[1] = 'new';
          return 0;
        },
      }),
      -1,
    );
    assert.equal(d.ids.indexOf('new'), 1);
    delete d.ids[0];
    assert.equal(d.ids.indexOf(undefined), -1);
    d.ids[0] = undefined;
    assert.equal(d.ids.indexOf(undefined), 0);
  });
  assert.deepEqual(result.ids, [undefined, 'new']);
  assert.equal(result.rows, start.rows);
});

test('borrowed search honors the actual receiver, cancellation and revocation', () => {
  const base = snapshot(['a', 'b']);
  let search, revoked;
  produce(base, (d) => {
    revoked = d;
    search = d.indexOf;
  });
  assert.equal(search.call({ length: 1, 0: 'b' }, 'b'), 0);
  assert.throws(() => search.call(revoked, 'b'), TypeError);
  const controller = new AbortController();
  assert.throws(
    () =>
      produce(
        base,
        (d) => {
          controller.abort();
          assert.throws(() => search.call(d, 'b'), { code: 'CANCELLED' });
        },
        { signal: controller.signal },
      ),
    { code: 'CANCELLED' },
  );
});

test('hits, misses and caught exhaustion charge exactly the native search work', () => {
  for (const needle of ['first', 'last', 'missing']) {
    const outcomes = new Set();
    for (let maxOperations = 1; maxOperations <= 80; maxOperations++) {
      const cow = createCow({ maxOperations });
      let base;
      try {
        base = cow.snapshot(['first', undefined, 'last']);
      } catch (error) {
        assert.equal(error.code, 'LIMIT');
        continue;
      }
      function run(native) {
        let hits = 0;
        try {
          cow.produce(base, (d) => {
            const wrapper = d.indexOf; // Charge the same method read on both paths.
            const method = native ? Array.prototype.indexOf : wrapper;
            try {
              for (; hits < 6; hits++) assert.equal(method.call(d, needle), base.indexOf(needle));
            } catch (error) {
              assert.equal(error.code, 'LIMIT');
              throw new Error('Recipe tried to replace exhaustion');
            }
          });
          return ['ok', hits];
        } catch (error) {
          assert.equal(error.code, 'LIMIT');
          return [error.code, hits];
        }
      }
      const actual = run(false);
      assert.deepEqual(actual, run(true));
      outcomes.add(actual[0]);
    }
    assert.deepEqual(outcomes, new Set(['LIMIT', 'ok']));
  }
});
