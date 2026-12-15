import { test } from 'vite-plus/test';
import assert from 'node:assert/strict';
import { applyPatches, createCow, createPagedSequence, snapshot } from '../dist/index.mjs';

// A test-only vendor implements the public protocol without a package install.
const schema = (validate) => ({ '~standard': { version: 1, vendor: 'test', validate } });
const issues = [{ message: 'balances must match', path: [{ key: 'balance' }] }];
const balances = schema((value) => (typeof value.balance === 'number' && value.balance === value.total ? { value } : { issues }));

test('schema is optional and its issues retain vendor messages and paths', () => {
  const base = snapshot({ balance: 1, total: 1 });
  const batch = [{ op: 'set', path: ['balance'], value: '12' }];
  assert.equal(applyPatches(base, batch).balance, '12');
  assert.equal(applyPatches(base, batch, { schema: undefined }).balance, '12');
  assert.throws(
    () => applyPatches(base, batch, { schema: balances }),
    (e) => e.code === 'SCHEMA' && e.issues === issues,
  );
  assert.equal(base.balance, 1);
});

test('authorization precedes a single final check, including forward and inverse replay', () => {
  const frozen = createCow({ autoFreeze: true });
  const base = frozen.snapshot({ balance: 1, total: 1, rows: [{ id: 1 }] });
  const change = frozen.produceWithPatches(base, (d) => {
    d.total++;
    d.balance++;
  });
  const events = [];
  const options = {
    authorize(patch) {
      events.push(patch.op);
      return true;
    },
    schema: schema((value) => {
      events.push('validate');
      assert.ok(Object.isFrozen(value) && Object.isFrozen(value.rows[0]));
      return value.balance === value.total ? { value: structuredClone(value) } : { issues };
    }),
  };
  const changed = frozen.applyPatches(base, change.patches, options);
  assert.deepEqual(changed, change.state);
  assert.equal(changed.rows, base.rows);
  const restored = frozen.applyPatches(changed, change.inversePatches, options);
  assert.deepEqual(restored, base);
  assert.equal(restored.rows, base.rows);
  assert.equal(frozen.applyPatches(base, [], options), base);
  assert.deepEqual(events, ['set', 'set', 'validate', 'set', 'set', 'validate', 'validate']);
  events.length = 0;
  assert.throws(() => frozen.applyPatches(base, change.patches, { ...options, authorize: () => false }), { code: 'AUTHORIZATION' });
  assert.throws(() => frozen.applyPatches(base, [{ op: 'unknown' }], options), { code: 'PATCH' });
  assert.deepEqual(events, []);
});

test('whole-root replacement and cross-field checks reject the batch atomically', () => {
  const base = snapshot({ balance: 1, total: 1 });
  const replace = { op: 'replaceRoot', path: [], value: { balance: 3, total: 0 } };
  assert.throws(() => applyPatches(base, [replace], { schema: balances }), { code: 'SCHEMA' });
  const corrected = applyPatches(base, [replace, { op: 'set', path: ['total'], value: 3 }], { schema: balances });
  assert.equal(corrected.balance, 3);
  assert.equal(base.balance, 1);
});

test('a retained schema candidate stays frozen even when validation rejects the batch', () => {
  const cow = createCow({ autoFreeze: true });
  const base = cow.snapshot({ rows: [{ n: 1 }] });
  const patch = { op: 'set', path: ['rows', 0, 'n'], value: 2 };
  let retained;
  const reject = schema((candidate) => {
    retained = candidate;
    return { issues };
  });
  assert.throws(() => cow.applyPatches(base, [patch], { schema: reject }), { code: 'SCHEMA' });
  for (const value of [retained, retained.rows, retained.rows[0]]) {
    assert.ok(Object.isFrozen(value));
  }
  assert.equal(Reflect.set(retained.rows[0], 'n', 3), false);
  assert.equal(retained.rows[0].n, 2);
  assert.equal(base.rows[0].n, 1);
});

test('equivalence preserves key presence, order, signed zero, and container kind', () => {
  const base = snapshot({ balance: '12', zero: -0, optional: undefined, rows: [] });
  for (const value of [
    { ...base, balance: 12 },
    { ...base, zero: 0 },
    { ...base, rows: {} },
    { zero: -0, balance: '12', optional: undefined, rows: [] },
    { balance: '12', zero: -0, rows: [] },
    null,
  ]) {
    assert.throws(() => applyPatches(base, [], { schema: schema(() => ({ value })) }), { code: 'SCHEMA' });
  }
  assert.equal(applyPatches(base, [], { schema: schema((value) => ({ value: { ...value } })) }), base);
});

test('schema copy admission checks descriptors and shares the batch work limit', () => {
  const base = snapshot({ n: 1 });
  const output = {
    get n() {
      return assert.fail('getter executed');
    },
  };
  assert.throws(() => applyPatches(base, [], { schema: schema(() => ({ value: output })) }), { code: 'TYPE' });
  const cow = createCow({ maxOperations: 8 });
  const small = cow.snapshot({ n: 1 });
  assert.equal(cow.applyPatches(small, [], { schema: schema((value) => ({ value })) }), small);
  assert.throws(() => cow.applyPatches(small, [], { schema: schema((value) => ({ value: { ...value } })) }), { code: 'LIMIT' });
});

test('malformed schemas and async results fail synchronously, vendor exceptions propagate', async () => {
  const base = snapshot({});
  for (const invalid of [
    null,
    {},
    { '~standard': { version: 2, vendor: 'test', validate() {} } },
    schema(() => undefined),
    schema(() => ({})),
    schema(() => ({ issues: false })),
    schema(async (value) => ({ value })),
    schema(async () => {
      throw Error('async failure');
    }),
  ]) {
    assert.throws(() => applyPatches(base, [], { schema: invalid }), { code: 'SCHEMA' });
  }
  const problem = Error('vendor exception');
  assert.throws(
    () =>
      applyPatches(base, [], {
        schema: schema(() => {
          throw problem;
        }),
      }),
    (e) => e === problem,
  );
  // Give the rejected validator promise time to surface an unhandled rejection.
  await new Promise((resolve) => setTimeout(resolve, 0));
});

test('paged replay passes its physical page root to the per-call schema', () => {
  const seq = createPagedSequence([1, 2]);
  const change = seq.setWithPatches(0, 3);
  const options = { schema: schema((pages) => (pages[0][0] === 3 ? { value: pages } : { issues })) };
  assert.deepEqual(seq.applyPatches(change.patches, options).toArray(), [3, 2]);
  assert.throws(() => seq.applyPatches([], options), { code: 'SCHEMA' });
});
