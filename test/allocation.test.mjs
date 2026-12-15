import { test } from 'vite-plus/test';
import assert from 'node:assert/strict';
import { CowError, createCow } from '../dist/index.mjs';

const limited = (maxAllocationSlots) => createCow({ maxAllocationSlots });
const exhausted = (e) => e instanceof CowError && e.code === 'LIMIT' && /allocation/i.test(e.message);

test('the allocation allowance is optional, positive, integral and safe', () => {
  for (const limit of [0, -1, 0.5, Infinity, NaN, 2 ** 53, '20', null]) {
    assert.throws(
      () => limited(limit),
      (e) => e instanceof CowError && e.code === 'LIMIT',
    );
  }
  assert.equal(createCow().limits.maxAllocationSlots, undefined);
  assert.deepEqual(limited(Number.MAX_SAFE_INTEGER).snapshot([1]), [1]);
});

test('admission charges container storage, metadata, descriptors and key lists', () => {
  // 14 slots for an empty record including the two counters, plus seven for
  // each numeric field (key, output entry and a four-field descriptor).
  assert.throws(() => limited(20).snapshot({ x: 1 }), exhausted);
  const cow = limited(21);
  const state = cow.snapshot({ x: 1 });
  assert.equal(cow.snapshot(state), state);
  assert.equal(state.x, 1);
});

test('create shares an allowance between admission and the recipe', () => {
  const cow = limited(26);
  const base = cow.snapshot({});
  assert.equal(
    cow.produce(base, () => {}),
    base,
  );
  assert.throws(() => cow.create({}, () => {}), exhausted);
  assert.ok(limited(27).create({}, () => {}));
});

test('reverting a copy pays for the copy and finalization even when the old root wins', () => {
  for (const slots of [28, 29]) {
    const cow = limited(slots);
    const base = cow.snapshot({ x: 0 });
    let draft;
    const run = () =>
      cow.produce(base, (d) => {
        draft = d;
        d.x++;
        d.x--;
      });
    if (slots === 28) assert.throws(run, exhausted);
    else assert.equal(run(), base);
    assert.throws(() => draft.x, TypeError);
    assert.equal(base.x, 0);
  }
});

test('one slot short aborts inverse patch generation or change publication', () => {
  // The plain edit uses 29. Forward and inverse cost 12 and 11. The change costs four.
  for (const slots of [40, 51, 55, 56]) {
    const cow = limited(slots);
    const base = cow.snapshot({});
    let draft;
    const edit = (d) => {
      draft = d;
      d.x = 1;
    };
    assert.equal(cow.produce(base, edit).x, 1);
    const run = () => cow.produceWithPatches(base, edit);
    if (slots < 56) assert.throws(run, exhausted);
    else assert.deepEqual(run().inversePatches, [{ op: 'remove', path: ['x'] }]);
    assert.throws(() => draft.x, TypeError);
    assert.equal(Object.hasOwn(base, 'x'), false);
  }
});

test('a caught failure poisons only its own transaction and revokes captured children', () => {
  const cow = limited(100);
  const base = cow.snapshot({ row: { value: 1 } });
  let child, independent;
  assert.throws(
    () =>
      cow.produce(base, (d) => {
        child = d.row;
        assert.throws(() => {
          d.items = Array(80).fill(0);
        }, exhausted);
        assert.throws(() => child.value, exhausted);
        independent = cow.produce(base, (inner) => {
          inner.row.value++;
        });
      }),
    exhausted,
  );
  assert.throws(() => child.value, TypeError);
  assert.equal(independent.row.value, 2);
  assert.equal(base.row.value, 1);
  assert.throws(
    () =>
      cow.produce(base, (d) => {
        assert.throws(() => {
          d.items = Array(80).fill(0);
        }, exhausted);
        throw new Error('later failure');
      }),
    exhausted,
  );
});

test('repeated small patch operations consume a single allowance', () => {
  const cow = limited(100);
  const base = cow.snapshot({ x: 0 });
  const patch = { op: 'set', path: ['x'], value: 1 };
  assert.equal(cow.applyPatches(base, [patch]).x, 1);
  let authorized = 0;
  assert.throws(
    () =>
      cow.applyPatches(base, [patch, patch], {
        authorize() {
          authorized++;
          return true;
        },
      }),
    exhausted,
  );
  assert.equal(authorized, 0); // Full batch admission exhausted the allowance before policy.
  assert.equal(base.x, 0);
});

test('equivalent schema output pays for admission and the final key comparison', () => {
  for (const slots of [35, 36]) {
    const cow = limited(slots);
    const base = cow.snapshot({});
    let validations = 0;
    const schema = {
      '~standard': {
        version: 1,
        vendor: 'test',
        validate() {
          validations++;
          return { value: {} };
        },
      },
    };
    const run = () => cow.applyPatches(base, [], { schema });
    if (slots === 35) assert.throws(run, exhausted);
    else assert.equal(run(), base);
    assert.equal(validations, 1);
  }
});

test('page construction charges both admissions, grouping and the returned wrapper', () => {
  assert.throws(() => limited(48).createPagedSequence([]), exhausted);
  assert.deepEqual(limited(49).createPagedSequence([]).toArray(), []);
});

test('flattening shared pages pays exactly once for each output position and the array', () => {
  for (const slots of [2048, 2049]) {
    const cow = limited(slots);
    const page = cow.snapshot(Array(128).fill(7));
    const root = cow.snapshot(Array(16).fill(page));
    const seq = cow.createPagedSequence([]).applyPatches([{ op: 'replaceRoot', path: [], value: root }]);
    assert.equal(seq.get(2047), 7);
    if (slots === 2048) assert.throws(() => seq.toArray(), exhausted);
    else assert.deepEqual(seq.toArray(), Array(2048).fill(7));
  }
});

test('a known 10,000-element copy needs 10,001 slots before the write takes effect', () => {
  // Draft setup costs 14. Eleven own-key lists cost 11 * 10,002, leaving
  // exactly 10,000 or 10,001 for the copy. Finalization needs another nine.
  for (const slots of [120036, 120037, 120045, 120046]) {
    const cow = limited(slots);
    const base = cow.snapshot(Array(10_000).fill(0));
    let copied = false;
    const run = () =>
      cow.produce(base, (d) => {
        for (let i = 0; i < 11; i++) Reflect.ownKeys(d);
        d[0] = 1;
        copied = true;
        d[0] = 0;
      });
    if (slots < 120046) assert.throws(run, exhausted);
    else assert.equal(run(), base);
    assert.equal(copied, slots >= 120037);
    assert.equal(base[0], 0);
  }
});

test('direct root replacement shares one allowance with both patch records', () => {
  for (const slots of [19, 20]) {
    const cow = limited(slots);
    const base = cow.snapshot({}),
      next = cow.snapshot({});
    const run = () => cow.replaceRoot(base, next);
    if (slots === 19) assert.throws(run, exhausted);
    else {
      const change = run();
      assert.equal(change.patches[0].value, next);
      assert.equal(change.inversePatches[0].value, base);
    }
  }
});

test('paged splice shares a budget with input admission, rebuilt pages and patch creation', () => {
  const cow = limited(350);
  const empty = cow.createPagedSequence([]);
  const raw = Array(16).fill(0);
  const owned = cow.snapshot(raw);
  for (const method of ['splice', 'spliceWithPatches']) {
    assert.throws(() => empty[method](0, 0, raw), exhausted);
    const result = empty[method](0, 0, owned);
    const edited = method === 'splice' ? result : result.state;
    assert.deepEqual(edited.toArray(), raw);
    if (method === 'spliceWithPatches') assert.equal(edited.applyPatches(result.inversePatches).length, 0);
    assert.equal(empty.length, 0);
  }
});

test('known array width is checked before key enumeration and unknown record width immediately after', () => {
  const cow = limited(20);
  let enumerations = 0,
    descriptors = 0;
  // Transparent instrumentation observes the order of ordinary reflection.
  const observe = (input) =>
    new Proxy(input, {
      ownKeys(target) {
        enumerations++;
        return Reflect.ownKeys(target);
      },
      getOwnPropertyDescriptor(target, key) {
        descriptors++;
        return Reflect.getOwnPropertyDescriptor(target, key);
      },
    });
  assert.throws(() => cow.snapshot(observe(Array(32).fill(0))), exhausted);
  assert.equal(enumerations, 0);
  assert.equal(descriptors, 1); // Only length was inspected.
  descriptors = 0;
  const record = Object.fromEntries(Array.from({ length: 32 }, (_, i) => [String(i), 0]));
  assert.throws(() => cow.snapshot(observe(record)), exhausted);
  assert.equal(enumerations, 1);
  assert.equal(descriptors, 0);
});

test('temporary array growth is charged even if the recipe intends to shrink it', () => {
  const cow = limited(128);
  const base = cow.snapshot([]);
  assert.throws(
    () =>
      cow.produce(base, (d) => {
        d.length = 10_000;
        d.length = 0;
      }),
    exhausted,
  );
  assert.throws(
    () =>
      cow.produce(base, (d) => {
        d[9999] = 0;
        d.length = 0;
      }),
    exhausted,
  );
  assert.equal(base.length, 0);
});
