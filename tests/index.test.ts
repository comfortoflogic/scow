import assert from 'node:assert/strict';
import { test } from 'vite-plus/test';
import { createCow } from '@comfortoflogic/scow';

test('the packaged engine admits once, reuses owned input and keeps failed edits private', () => {
  const engine = createCow();
  const input = { count: 1, keep: { id: 'a' } };
  const base = engine.create(input, () => {});
  assert.notEqual(base.keep, input.keep);
  assert.equal(
    engine.create(base, () => {}),
    base,
  );
  assert.equal(engine.isSnapshot(input), false);
  assert.equal(engine.isSnapshot(base.keep), true);

  const change = engine.produceWithPatches(base, (draft) => {
    draft.count++;
  });
  assert.equal(engine.applyPatches(base, change.patches).keep, base.keep);
  assert.deepEqual(engine.applyPatches(change.state, change.inversePatches), base);
  const failure = new Error('stop editing');
  assert.throws(
    () =>
      engine.create(base, (draft) => {
        draft.count++;
        throw failure;
      }),
    (e) => e === failure,
  );
  assert.equal(base.count, 1);
  assert.throws(() => engine.create({ count: NaN }, () => assert.fail('invalid input reached recipe')), { code: 'TYPE' });
});

test('the published package exposes snapshot reconciliation and diff', async () => {
  const { snapshot, diff, reconcile, applyPatches } = await import('@comfortoflogic/scow');
  const base = snapshot([{ n: 1 }, { n: 2 }]);
  const next = reconcile(base, [{ n: 2 }, { n: 1 }]);
  assert.equal(next[0], base[1]);
  assert.equal(next[1], base[0]);
  assert.deepEqual(applyPatches(base, diff(base, next)), next);
});
