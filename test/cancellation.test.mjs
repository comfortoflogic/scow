import { test } from 'vite-plus/test';
import assert from 'node:assert/strict';
import { createCow, CowError } from '../dist/index.mjs';

const code = (expected) => (error) => error instanceof CowError && error.code === expected;

test('pre-cancelled native and paged calls stop before inspecting input or running callbacks', () => {
  const cow = createCow();
  const base = cow.snapshot({ n: 1 }),
    pages = cow.createPagedSequence([1]);
  const controller = new AbortController();
  controller.abort();
  const options = { signal: controller.signal, authorize: () => assert.fail('policy ran') };
  const recipe = () => assert.fail('recipe ran');
  const input = new Proxy([], {
    ownKeys() {
      assert.fail('input inspected');
    },
  });
  for (const call of [
    () => cow.snapshot(input, options),
    () => cow.isSnapshot(base, options),
    () => cow.create(input, recipe, options),
    () => cow.replaceRoot(base, input, options),
    () => cow.produce(base, recipe, options),
    () => cow.produceWithPatches(base, recipe, options),
    () => cow.applyPatches(base, input, options),
    () => cow.createPagedSequence(input, options),
    () => pages.get(0, options),
    () => pages.toArray(options),
    () => pages.set(0, 2, options),
    () => pages.setWithPatches(0, 2, options),
    () => pages.splice(0, 1, input, options),
    () => pages.spliceWithPatches(0, 1, input, options),
    () => pages.applyPatches(input, options),
  ])
    assert.throws(call, code('CANCELLED'));
  assert.equal(base.n, 1);
  assert.deepEqual(pages.toArray(), [1]);
});

test('cancellation revokes a detached child, discards writes and permits an independent nested call', () => {
  const cow = createCow(),
    base = cow.snapshot({ row: { n: 1 } });
  for (const method of ['create', 'produce', 'produceWithPatches']) {
    const controller = new AbortController(),
      options = { signal: controller.signal };
    let child, inner;
    assert.throws(
      () =>
        cow[method](
          base,
          (draft) => {
            child = draft.row;
            child.n = 5;
            delete draft.row;
            controller.abort();
            assert.throws(() => child.n, code('CANCELLED'));
            assert.throws(() => cow.produce(base, () => {}, options), code('CANCELLED'));
            inner = cow.produce(base, (d) => {
              d.row.n++;
            });
            // Returning normally after catching cancellation cannot commit the outer edit.
          },
          options,
        ),
      code('CANCELLED'),
    );
    assert.throws(() => child.n, TypeError);
    assert.equal(base.row.n, 1);
    assert.equal(inner.row.n, 2);
  }
});

test('observed cancellation survives a reset of a structural signal', () => {
  const cow = createCow(),
    base = cow.snapshot({});
  const signal = { aborted: false };
  assert.throws(
    () =>
      cow.produce(
        base,
        (draft) => {
          signal.aborted = true;
          assert.throws(() => draft.x, code('CANCELLED'));
          signal.aborted = false;
          throw new Error('later exception');
        },
        { signal },
      ),
    code('CANCELLED'),
  );
  assert.equal(
    cow.produce(base, () => {}, { signal }),
    base,
  );
});

test('either exhausted resource takes precedence over later aborts and callback errors', () => {
  for (const limits of [{ maxOperations: 8 }, { maxAllocationSlots: 30 }]) {
    const cow = createCow(limits),
      base = cow.snapshot({ n: 1 });
    const controller = new AbortController();
    let captured;
    assert.throws(
      () =>
        cow.produce(
          base,
          (draft) => {
            captured = draft;
            assert.throws(() => {
              draft.rows = Array(30).fill(0);
            }, code('LIMIT'));
            controller.abort();
            assert.throws(() => draft.n, code('LIMIT'));
            throw new Error('later exception');
          },
          { signal: controller.signal },
        ),
      code('LIMIT'),
    );
    assert.throws(() => captured.n, TypeError);
    assert.equal(base.n, 1);
  }
});

test('aborting in policy stops later operations and schema checks for native and paged replay', () => {
  const cow = createCow(),
    native = cow.snapshot([1]),
    paged = cow.createPagedSequence([1]);
  for (const [path, apply] of [
    [[0], (batch, options) => cow.applyPatches(native, batch, options)],
    [[0, 0], (batch, options) => paged.applyPatches(batch, options)],
  ]) {
    const controller = new AbortController();
    const patch = { op: 'set', path, value: 2 };
    let calls = 0;
    assert.throws(
      () =>
        apply([patch, patch], {
          signal: controller.signal,
          authorize() {
            calls++;
            controller.abort();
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
      code('CANCELLED'),
    );
    assert.equal(calls, 1);
  }
  assert.equal(native[0], 1);
  assert.equal(paged.get(0), 1);
});

test('an abort in the final schema check also cancels an otherwise successful replay', () => {
  const cow = createCow(),
    base = cow.snapshot({ n: 1 }),
    controller = new AbortController();
  const schema = {
    '~standard': {
      version: 1,
      vendor: 'test',
      validate(value) {
        assert.equal(value.n, 2);
        controller.abort();
        return { value };
      },
    },
  };
  assert.throws(
    () => cow.applyPatches(base, [{ op: 'set', path: ['n'], value: 2 }], { signal: controller.signal, schema }),
    code('CANCELLED'),
  );
  assert.equal(base.n, 1);
});

test('compound operations carry cancellation from input admission into subsequent phases', () => {
  const cow = createCow(),
    base = cow.snapshot({}),
    page = cow.createPagedSequence([1]);
  for (const call of [
    (input, opts) => cow.snapshot(input, opts),
    (input, opts) => cow.replaceRoot(base, input, opts),
    (input, opts) => cow.create(input, () => assert.fail('recipe ran'), opts),
    (input, opts) => cow.createPagedSequence(input, opts),
    (input, opts) => page.splice(0, 1, input, opts),
    (input, opts) => page.spliceWithPatches(0, 1, input, opts),
  ]) {
    const controller = new AbortController();
    const input = new Proxy([], {
      ownKeys(target) {
        controller.abort();
        return Reflect.ownKeys(target);
      },
    });
    assert.throws(() => call(input, { signal: controller.signal }), code('CANCELLED'));
  }
  assert.deepEqual(page.toArray(), [1]);
});

test('explicitly sharing a signal cancels both active sessions', () => {
  const cow = createCow(),
    base = cow.snapshot({ n: 1 }),
    controller = new AbortController();
  const options = { signal: controller.signal };
  let outer, inner;
  assert.throws(
    () =>
      cow.produce(
        base,
        (d) => {
          outer = d;
          d.n++;
          assert.throws(
            () =>
              cow.produce(
                base,
                (nested) => {
                  inner = nested;
                  controller.abort();
                },
                options,
              ),
            code('CANCELLED'),
          );
          assert.throws(() => inner.n, TypeError);
        },
        options,
      ),
    code('CANCELLED'),
  );
  assert.throws(() => outer.n, TypeError);
  assert.equal(base.n, 1);
});

test('completed page versions do not inherit cancellation from a previous call', () => {
  const cow = createCow(),
    controller = new AbortController();
  const options = { signal: controller.signal };
  const page = cow.createPagedSequence([1], options).set(0, 2, options);
  controller.abort();
  assert.equal(page.get(0), 2);
  assert.deepEqual(page.applyPatches([]).toArray(), [2]);
  assert.throws(() => page.get(0, options), code('CANCELLED'));
});
