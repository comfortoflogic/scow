import assert from 'node:assert/strict';
import { test } from 'vite-plus/test';
import { diff, isSnapshot, reconcile, snapshot } from '@comfortoflogic/scow';
import produceDefault, {
  Immer,
  applyPatches,
  castDraft,
  castImmutable,
  current,
  enableMapSet,
  enablePatches,
  freeze,
  isDraft,
  isDraftable,
  nothing,
  produce,
  produceWithPatches,
  setAutoFreeze,
} from '@comfortoflogic/scow/immer';

test('default and named produce auto-admit, share default store with scow core, and freeze by default', () => {
  assert.equal(produceDefault, produce);
  enableMapSet();
  enablePatches();

  const raw = { user: { name: 'Ada' }, tags: ['a'], settings: { dark: true } };
  const next = produce(raw, (draft) => {
    assert.equal(isDraft(draft), true);
    assert.equal(isDraft(draft.user), true);
    draft.user.name = 'Grace';
    draft.tags.push('b');
  });

  // Raw caller object is never mutated or frozen.
  assert.equal(raw.user.name, 'Ada');
  assert.deepEqual(raw.tags, ['a']);
  assert.equal(Object.isFrozen(raw), false);

  // Published state defaults to autoFreeze: true (matching Immer) and is owned by core scow.
  assert.equal(next.user.name, 'Grace');
  assert.deepEqual(next.tags, ['a', 'b']);
  assert.equal(Object.isFrozen(next), true);
  assert.equal(Object.isFrozen(next.user), true);
  assert.equal(isSnapshot(next), true);

  // Second call hits scow's fast owned path and preserves structural sharing.
  const third = produce(next, (draft) => {
    draft.user.name = 'Katherine';
  });
  assert.equal(third.settings, next.settings);
  assert.equal(third.tags, next.tags);

  // Interoperates directly with core scow APIs (reconcile, diff, snapshot).
  const coreSnap = snapshot({ count: 1, keep: { ok: true } });
  const updatedCore = produce(coreSnap, (draft) => {
    draft.count = 2;
  });
  assert.equal(updatedCore.keep, coreSnap.keep);
  assert.equal(diff(coreSnap, updatedCore).length, 1);
  const reconciled = reconcile(updatedCore, { count: 2, keep: { ok: true } });
  assert.equal(reconciled, updatedCore);
});

test('curried produce supports React setState and Redux reducer patterns with extra args', () => {
  const increment = produce((draft) => {
    draft.count += 1;
  });
  const s1 = increment({ count: 10, label: 'x' });
  const s2 = increment(s1);
  assert.equal(s2.count, 12);
  assert.equal(s2.label, 'x');

  const initial = { todos: [], count: 0 };
  const reducer = produce((draft, action) => {
    if (action.type === 'add') {
      draft.todos.push(action.text);
      draft.count++;
    }
  }, initial);

  const a = reducer(undefined, { type: 'add', text: 'first' });
  const b = reducer(a, { type: 'add', text: 'second' });
  assert.deepEqual(b.todos, ['first', 'second']);
  assert.equal(b.count, 2);
  assert.equal(initial.count, 0);
});

test('recipe return values, nothing, returning draft, primitives, and draft+return conflict', () => {
  const base = { a: 1, b: 2 };
  // Returning a brand new object replaces root.
  const replaced = produce(base, () => ({ a: 99, b: 100 }));
  assert.equal(replaced.a, 99);
  assert.equal(Object.isFrozen(replaced), true);
  assert.equal(isSnapshot(replaced), true);

  // Returning `nothing` yields undefined.
  assert.equal(
    produce(base, () => nothing),
    undefined,
  );

  // Returning the draft itself commits draft edits cleanly.
  const returnedDraft = produce(base, (d) => {
    d.a = 7;
    return d;
  });
  assert.equal(returnedDraft.a, 7);

  // Mutating the draft AND returning a different value throws (matching Immer).
  assert.throws(
    () =>
      produce(base, (d) => {
        d.a = 7;
        return { a: 8, b: 9 };
      }),
    { code: 'RECIPE' },
  );
  assert.throws(
    () =>
      produce(base, (d) => {
        d.a = 7;
        return nothing;
      }),
    { code: 'RECIPE' },
  );

  // Primitive bases work seamlessly.
  assert.equal(
    produce(1, (n) => n + 1),
    2,
  );
  assert.equal(
    produce(1, () => nothing),
    undefined,
  );
  assert.equal(produce(undefined, () => ({ ok: true })).ok, true);

  // Nested produce(liveDraft, ...) works inside an outer recipe.
  const nested = produce({ nested: { count: 1 } }, (draft) => {
    produce(draft.nested, (sub) => {
      sub.count += 5;
    });
  });
  assert.equal(nested.nested.count, 6);
});

test('current() returns a detached plain copy without leaking internal mutable storage', () => {
  let snapshotDuringRecipe;
  let mapSnapshot;
  let setSnapshot;

  const next = produce(
    {
      user: { name: 'Ada' },
      items: [1, 2],
      map: new Map([['a', { n: 1 }]]),
      set: new Set([{ id: 1 }]),
    },
    (draft) => {
      draft.user.name = 'Grace';
      draft.items.push(3);
      draft.map.get('a').n = 2;
      draft.set.add({ id: 2 });

      snapshotDuringRecipe = current(draft);
      mapSnapshot = current(draft.map);
      setSnapshot = current(draft.set);

      // Mutating the detached copy returned by current() must never corrupt the draft or result.
      snapshotDuringRecipe.user.name = 'TAMPERED';
      snapshotDuringRecipe.items.push(999);
      mapSnapshot.get('a').n = 999;
      assert.equal(isDraft(snapshotDuringRecipe), false);
      assert.equal(isDraft(snapshotDuringRecipe.user), false);
      assert.equal(Object.getPrototypeOf(snapshotDuringRecipe), Object.prototype);
    },
  );

  assert.equal(next.user.name, 'Grace');
  assert.deepEqual(next.items, [1, 2, 3]);
  assert.equal(next.map.get('a').n, 2);
  assert.equal(next.set.size, 2);
  assert.equal(setSnapshot.size, 2);

  // current() rejects non-drafts and primitives.
  assert.throws(() => current({ a: 1 }), { code: 'DRAFT' });
  assert.throws(() => current(next), { code: 'DRAFT' });
  assert.throws(() => current(42), { code: 'DRAFT' });
});

test('produceWithPatches and applyPatches support Immer patch format across records, arrays, Map, Set, and root', () => {
  // 1. Records (add / replace / remove) + patchListener on produce()
  let heard;
  const baseObj = { a: 1, b: 2 };
  const nextObj = produce(
    baseObj,
    (d) => {
      d.a = 10;
      delete d.b;
      d.c = 3;
    },
    (p, inv) => {
      heard = [p, inv];
    },
  );
  assert.deepEqual(heard[0], [
    { op: 'replace', path: ['a'], value: 10 },
    { op: 'remove', path: ['b'] },
    { op: 'add', path: ['c'], value: 3 },
  ]);
  assert.deepEqual(applyPatches(baseObj, heard[0]), nextObj);
  assert.deepEqual(
    applyPatches(nextObj, heard[1]),
    produce(baseObj, () => {}),
  );

  // 2. Arrays (push, pop, shift, splice, length truncation, RFC-6902 '-' append)
  const [afterPush, pushP, pushInv] = produceWithPatches([1, 2], (d) => {
    d.push(3);
  });
  assert.deepEqual(pushP, [{ op: 'add', path: [2], value: 3 }]);
  assert.deepEqual(pushInv, [{ op: 'remove', path: [2] }]);
  assert.deepEqual(applyPatches([1, 2], pushP), afterPush);
  assert.deepEqual(applyPatches(afterPush, pushInv), [1, 2]);

  const [afterShift, shiftP, shiftInv] = produceWithPatches([1, 2, 3], (d) => {
    d.shift();
  });
  assert.deepEqual(shiftP, [
    { op: 'replace', path: [0], value: 2 },
    { op: 'replace', path: [1], value: 3 },
    { op: 'remove', path: [2] },
  ]);
  assert.deepEqual(applyPatches([1, 2, 3], shiftP), afterShift);
  assert.deepEqual(applyPatches(afterShift, shiftInv), [1, 2, 3]);

  assert.deepEqual(applyPatches([1, 2, 3], [{ op: 'add', path: ['-'], value: 4 }]), [1, 2, 3, 4]);
  assert.deepEqual(applyPatches([1, 2, 3], [{ op: 'add', path: [1], value: 99 }]), [1, 99, 2, 3]);
  assert.deepEqual(applyPatches([1, 2, 3, 4], [{ op: 'replace', path: ['length'], value: 2 }]), [1, 2]);

  // 3. Map patches
  const baseMap = new Map([
    ['a', 1],
    ['b', 2],
  ]);
  const [nextMap, mapP, mapInv] = produceWithPatches(baseMap, (d) => {
    d.set('a', 10);
    d.delete('b');
    d.set('c', 3);
  });
  assert.deepEqual(mapP, [
    { op: 'replace', path: ['a'], value: 10 },
    { op: 'remove', path: ['b'] },
    { op: 'add', path: ['c'], value: 3 },
  ]);
  const replayedMap = applyPatches(baseMap, mapP);
  assert.deepEqual([...replayedMap.entries()], [...nextMap.entries()]);
  const undoneMap = applyPatches(replayedMap, mapInv);
  assert.deepEqual([...undoneMap.entries()], [...baseMap.entries()]);

  // 4. Set patches
  const baseSet = new Set([1, 2]);
  const [nextSet, setP, setInv] = produceWithPatches(baseSet, (d) => {
    d.delete(1);
    d.add(3);
  });
  const replayedSet = applyPatches(baseSet, setP);
  assert.deepEqual([...replayedSet], [...nextSet]);
  const undoneSet = applyPatches(replayedSet, setInv);
  assert.equal(undoneSet.size, 2);
  assert.equal(undoneSet.has(1) && undoneSet.has(2), true);

  // 5. Curried produceWithPatches & root replacement / nothing
  const curried = produceWithPatches(
    (d, delta) => {
      d.n += delta;
    },
    { n: 0 },
  );
  const [cState, cPatches, cInv] = curried(undefined, 5);
  assert.equal(cState.n, 5);
  assert.deepEqual(applyPatches({ n: 0 }, cPatches), cState);
  assert.equal(applyPatches(cState, cInv).n, 0);

  const [nothingRes, nothingP, nothingInv] = produceWithPatches({ x: 1 }, () => nothing);
  assert.equal(nothingRes, undefined);
  assert.equal(applyPatches({ x: 1 }, nothingP), undefined);
  assert.equal(applyPatches(undefined, nothingInv).x, 1);
});

test('applyPatches enforces scow security boundaries, authorize policy, Standard Schema, and cancellation', () => {
  const base = produce({ balance: 100, total: 100, audit: ['init'] }, () => {});

  // Reserved keys rejected before touching state or calling authorize.
  let policyCalls = 0;
  for (const bad of ['__proto__', 'constructor', 'prototype']) {
    assert.throws(
      () =>
        applyPatches(base, [{ op: 'add', path: [bad], value: 1 }], {
          authorize() {
            policyCalls++;
            return true;
          },
        }),
      { code: 'KEY' },
    );
  }
  assert.equal(policyCalls, 0);

  // Policy denial + Standard Schema v1 validation on Immer patches.
  const schema = {
    '~standard': {
      version: 1,
      vendor: 'test',
      validate(v) {
        return v.balance === v.total ? { value: v } : { issues: [{ message: 'mismatch', path: ['total'] }] };
      },
    },
  };
  const allowBalance = (p) => p.path[0] === 'balance' || p.path[0] === 'total';

  const ok = applyPatches(
    base,
    [
      { op: 'replace', path: ['balance'], value: 120 },
      { op: 'replace', path: ['total'], value: 120 },
    ],
    { authorize: allowBalance, schema },
  );
  assert.equal(ok.balance, 120);

  assert.throws(() => applyPatches(ok, [{ op: 'replace', path: ['balance'], value: 50 }], { authorize: allowBalance, schema }), {
    code: 'SCHEMA',
  });
  assert.throws(() => applyPatches(ok, [{ op: 'add', path: ['audit', 1], value: 'forged' }], { authorize: allowBalance, schema }), {
    code: 'AUTHORIZATION',
  });
  assert.equal(ok.balance, 120);

  // Cooperative cancellation
  const ctrl = new AbortController();
  ctrl.abort();
  assert.throws(() => applyPatches(ok, [{ op: 'replace', path: ['balance'], value: 1 }], { signal: ctrl.signal }), {
    code: 'CANCELLED',
  });
});

test('Immer class, setAutoFreeze, freeze, isDraftable, castDraft, and castImmutable work cleanly', () => {
  // Isolated Immer instance with custom limits and autoFreeze: false
  const immer = new Immer({ autoFreeze: false, maxArrayLength: 4 });
  const { produce: p, produceWithPatches: pwp, applyPatches: ap } = immer;

  const s1 = p({ list: [1, 2] }, (d) => {
    d.list.push(3);
  });
  assert.equal(Object.isFrozen(s1), false);
  assert.deepEqual(s1.list, [1, 2, 3]);
  assert.throws(
    () =>
      p(s1, (d) => {
        d.list.push(4, 5);
      }),
    { code: 'LIMIT' },
  );

  const [s2, patches, inv] = pwp(s1, (d) => {
    d.list.push(4);
  });
  assert.deepEqual(ap(s1, patches).list, [1, 2, 3, 4]);
  assert.deepEqual(ap(s2, inv).list, [1, 2, 3]);

  immer.setAutoFreeze(true);
  const s3 = p(s2, (d) => {
    d.list[0] = 99;
  });
  assert.equal(Object.isFrozen(s3), true);

  // Module-level setAutoFreeze toggle (restore to true after test)
  try {
    setAutoFreeze(false);
    const unfrozen = produce({ x: 1 }, (d) => {
      d.x = 2;
    });
    assert.equal(Object.isFrozen(unfrozen), false);
  } finally {
    setAutoFreeze(true);
  }

  // Helpers
  assert.equal(isDraftable({}), true);
  assert.equal(isDraftable([]), true);
  assert.equal(isDraftable(new Map()), true);
  assert.equal(isDraftable(new Set()), true);
  assert.equal(isDraftable(new Date()), false);
  assert.equal(isDraftable(42), false);

  const deep = freeze({ nested: { a: 1 } }, true);
  assert.equal(Object.isFrozen(deep) && Object.isFrozen(deep.nested), true);

  const obj = { a: 1 };
  assert.equal(castDraft(obj), obj);
  assert.equal(castImmutable(obj), obj);
});
