import { test } from 'vite-plus/test';
import assert from 'node:assert/strict';
import { createCow, snapshot, replaceRoot, produce, create, produceWithPatches, applyPatches, CowError } from '../dist/index.mjs';

const err = (code) => (e) => e instanceof CowError && e.code === code;
const values = (v) =>
  Array.isArray(v)
    ? v.map(values)
    : v !== null && typeof v === 'object'
      ? Object.fromEntries(Object.keys(v).map((k) => [k, values(v[k])]))
      : v;

test('numeric record fields preserve signed zero and the exact snapshot allowances', () => {
  const raw = { aa: -0, b: 2, c: 3 };
  // Three fields take three visits plus the root visit and its three-key list.
  // The counted importer also charges for each descriptor and ownership entry.
  for (const [limit, exact] of Object.entries({ maxOperations: 7, maxNodes: 4, maxStringUnits: 4, maxAllocationSlots: 35 })) {
    assert.throws(() => createCow({ [limit]: exact - 1, autoFreeze: true }).snapshot(raw), err('LIMIT'));
    const result = createCow({ [limit]: exact, autoFreeze: true }).snapshot(raw);
    assert.deepEqual(Object.keys(result), ['aa', 'b', 'c']);
    assert.ok(Object.is(result.aa, -0) && Object.isFrozen(result));
    assert.equal(Object.getPrototypeOf(result), null);
  }
  for (const invalid of [NaN, Infinity, -Infinity]) {
    assert.throws(() => snapshot({ before: 1, invalid }), err('TYPE'));
  }
});

test('one inserted field preserves collection ownership and exact size limits', () => {
  const c = createCow();
  const base = c.create({ map: new Map([[1, 2]]) }, () => {});
  const next = c.produce(base, (d) => {
    d.flag = true;
  });
  // Admission may reuse an owned root, but must still see its original Map.
  assert.throws(() => c.snapshot(next), err('TYPE'));
  const extended = c.produce(next, (d) => {
    d.set = new Set([3]);
  });
  assert.equal(extended.map, base.map);
  assert.equal(extended.set.has(3), true);
  for (const [limits, value] of [
    [{ maxNodes: 3 }, { n: 1 }],
    [{ maxDepth: 2 }, { n: {} }],
    [{ maxStringUnits: 3 }, 'ab'],
  ]) {
    const limited = createCow(limits);
    const original = limited.snapshot({ x: 0 });
    assert.throws(
      () =>
        limited.produce(original, (d) => {
          d.y = value;
        }),
      err('LIMIT'),
    );
    assert.deepEqual(Object.keys(original), ['x']);
  }
});

test('mixed edits after an insertion resolve live drafts, aliases and reverted keys', () => {
  const base = snapshot({ kept: { n: 1 } });
  const change = produceWithPatches(base, (d) => {
    d.added = { n: 2 };
    d.kept.n++;
    d.alias = d.added;
    delete d.added;
    d.alias.n++;
  });
  assert.deepEqual(values(change.state), { kept: { n: 2 }, alias: { n: 3 } });
  assert.deepEqual(values(applyPatches(change.state, change.inversePatches)), values(base));
  assert.equal(
    produce(base, (d) => {
      d.extra = 1;
      delete d.extra;
    }),
    base,
  );
  assert.throws(
    () =>
      produce(base, (d) => {
        d.loop = d;
      }),
    err('CYCLE'),
  );
});

test('admission copies externally owned data and freezes a canonical graph when autoFreeze is enabled', () => {
  const original = { nested: { n: 1 }, list: [{ n: 2 }], missing: undefined };
  const s = snapshot(original, { autoFreeze: true });
  assert.notEqual(s, original);
  assert.equal(Object.getPrototypeOf(s), null);
  assert.equal(Object.getPrototypeOf(s.nested), null);
  assert.ok(Object.isFrozen(s) && Object.isFrozen(s.nested) && Object.isFrozen(s.list) && Object.isFrozen(s.list[0]));
  original.nested.n = 100;
  assert.equal(s.nested.n, 1);
  assert.equal(Object.hasOwn(s, 'missing'), true);
  assert.throws(() => {
    s.nested.n = 2;
  }, TypeError);
  assert.equal(snapshot(s), s);
});
test('autoFreeze defaults to false and can be configured per engine or per call', () => {
  const defaultCow = createCow();
  assert.equal(defaultCow.limits.autoFreeze, false);
  const raw = { nested: { n: 1 }, list: [{ n: 2 }] };
  const s = defaultCow.snapshot(raw);
  assert.equal(Object.isFrozen(s), false);
  assert.equal(Object.isFrozen(s.nested), false);
  assert.equal(Object.isFrozen(s.list), false);
  assert.equal(Object.getPrototypeOf(s), null);
  raw.nested.n = 99;
  assert.equal(s.nested.n, 1);

  const unfrozenNext = defaultCow.produce(s, (d) => {
    d.nested.n++;
  });
  assert.equal(Object.isFrozen(unfrozenNext), false);
  assert.equal(Object.isFrozen(unfrozenNext.nested), false);
  assert.equal(unfrozenNext.list, s.list);
  assert.equal(s.nested.n, 1);
  assert.equal(unfrozenNext.nested.n, 2);

  // Per-call opt-in freezes newly published containers without affecting untouched branches.
  const frozenCall = defaultCow.produce(
    s,
    (d) => {
      d.nested.n = 5;
    },
    { autoFreeze: true },
  );
  assert.equal(Object.isFrozen(frozenCall), true);
  assert.equal(Object.isFrozen(frozenCall.nested), true);
  assert.equal(frozenCall.list, s.list);
  assert.equal(Object.isFrozen(s.nested), false);

  // Engine-level opt-in freezes all calls by default and supports per-call opt-out.
  const frozenCow = createCow({ autoFreeze: true });
  assert.equal(frozenCow.limits.autoFreeze, true);
  const fBase = frozenCow.snapshot({ a: { x: 1 }, b: [1, 2] });
  assert.ok(Object.isFrozen(fBase) && Object.isFrozen(fBase.a) && Object.isFrozen(fBase.b));
  const fNext = frozenCow.produce(fBase, (d) => {
    d.a.x++;
  });
  assert.ok(Object.isFrozen(fNext) && Object.isFrozen(fNext.a));
  const fOptOut = frozenCow.produce(
    fBase,
    (d) => {
      d.a.x = 10;
    },
    { autoFreeze: false },
  );
  assert.equal(Object.isFrozen(fOptOut), false);
  assert.equal(Object.isFrozen(fOptOut.a), false);
  assert.equal(fOptOut.b, fBase.b);
  assert.equal(Object.isFrozen(fOptOut.b), true);

  // Collections, paged sequences, and persistent vectors obey autoFreeze too.
  const pagedDefault = defaultCow.createPagedSequence([{ n: 1 }]);
  assert.equal(Object.isFrozen(pagedDefault.toArray()), false);
  assert.equal(Object.isFrozen(pagedDefault.toArray({ autoFreeze: true })), true);
  const vecDefault = defaultCow.createPersistentVector([{ n: 1 }]);
  assert.equal(Object.isFrozen(vecDefault.toArray()), false);
  assert.equal(Object.isFrozen(vecDefault.toArray({ autoFreeze: true })), true);
  const vecFrozen = frozenCow.createPersistentVector([{ n: 1 }]);
  assert.equal(Object.isFrozen(vecFrozen.toArray()), true);
  assert.equal(Object.isFrozen(vecFrozen.toArray({ autoFreeze: false })), false);

  // Invalid autoFreeze values are rejected with CowError('TYPE').
  for (const bad of ['true', 1, 0, null, {}]) {
    assert.throws(() => createCow({ autoFreeze: bad }), err('TYPE'));
    assert.throws(() => defaultCow.snapshot({ a: 1 }, { autoFreeze: bad }), err('TYPE'));
    assert.throws(() => defaultCow.produce(s, () => {}, { autoFreeze: bad }), err('TYPE'));
    assert.throws(() => defaultCow.isSnapshot(s, { autoFreeze: bad }), err('TYPE'));
  }
});
test('copy-on-write shares untouched branches and preserves original', () => {
  const s = snapshot({ a: { x: 1 }, b: { x: 2 }, c: [1, 2] }, { autoFreeze: true });
  const n = produce(
    s,
    (d) => {
      d.a.x++;
    },
    { autoFreeze: true },
  );
  assert.equal(n.a.x, 2);
  assert.equal(s.a.x, 1);
  assert.notEqual(n, s);
  assert.notEqual(n.a, s.a);
  assert.equal(n.b, s.b);
  assert.equal(n.c, s.c);
  assert.ok(Object.isFrozen(n.a));
});
test('read-only, same-value and reverted writes preserve identity', () => {
  const s = snapshot({ a: { x: 1 }, b: [1, 2] });
  assert.equal(
    produce(s, (d) => {
      assert.equal(d.a.x, 1);
      assert.equal(d.a, d.a);
      assert.deepEqual([...d.b], [1, 2]);
    }),
    s,
  );
  assert.equal(
    produce(s, (d) => {
      d.a.x = 1;
      const child = d.a;
      d.a = child;
      d.b[0] = 1;
    }),
    s,
  );
  assert.equal(
    produce(s, (d) => {
      d.a.x = 2;
      d.a.x = 1;
    }),
    s,
  );
});
test('detached drafts cannot mutate their former parent', () => {
  const s = snapshot({ a: { x: 1 }, b: { x: 2 } });
  const n = produce(s, (d) => {
    const detached = d.a;
    d.a = { x: 7 };
    detached.x = 100;
  });
  assert.equal(n.a.x, 7);
  assert.equal(s.a.x, 1);
  assert.equal(n.b, s.b);
});
test('external assignments are copied immediately and preserve original', () => {
  const external = { x: 7 };
  const s = snapshot({ a: { x: 1 } });
  const n = produce(s, (d) => {
    d.a = external;
    external.x = 99;
    d.a.x = 8;
  });
  assert.equal(n.a.x, 8);
  assert.equal(external.x, 99);
});

test('draft reflection follows current own fields and exposes the same child as a read', () => {
  const base = snapshot({ item: { n: 1 }, optional: undefined, rows: [1] });
  let descriptorChild;
  produce(base, (draft) => {
    assert.equal(Object.getPrototypeOf(draft), null);
    assert.equal(Object.isExtensible(draft), true);
    assert.equal('optional' in draft, true);
    delete draft.optional;
    assert.equal('optional' in draft, false);
    assert.deepEqual(Reflect.ownKeys(draft), ['item', 'rows']);
    const descriptor = Object.getOwnPropertyDescriptor(draft, 'item');
    descriptorChild = descriptor.value;
    assert.equal(descriptorChild, draft.item);
    assert.ok(descriptor.writable && descriptor.configurable && descriptor.enumerable);
    assert.equal('push' in draft.rows, true);
    assert.equal(Object.hasOwn(draft.rows, 'push'), false);
    assert.deepEqual(Object.getOwnPropertyDescriptor(draft.rows, 'length'), {
      value: 1,
      writable: true,
      configurable: false,
      enumerable: false,
    });
  });
  assert.throws(() => descriptorChild.n, TypeError);
});
test('array native methods, movement and mutations after moves', () => {
  const s = snapshot({ a: [{ n: 3 }, { n: 1 }, { n: 2 }] });
  const n = produce(s, (d) => {
    const first = d.a[0];
    d.a.sort((a, b) => a.n - b.n);
    assert.equal(d.a[2], first);
    first.n = 4;
    d.a.splice(1, 1, { n: 9 });
    d.a.push({ n: 7 });
    d.a.unshift({ n: 0 });
    d.a.pop();
    d.a.shift();
    assert.deepEqual(
      d.a.map((x) => x.n),
      [1, 9, 4],
    );
    assert.equal(Array.isArray(d.a), true);
    assert.equal(Object.getOwnPropertyDescriptor(d.a, 'length').value, 3);
    assert.deepEqual(Object.keys(d.a), ['0', '1', '2']);
    assert.deepEqual(Reflect.ownKeys(d.a), ['0', '1', '2', 'length']);
  });
  assert.deepEqual(
    n.a.map((x) => x.n),
    [1, 9, 4],
  );
  assert.deepEqual(
    s.a.map((x) => x.n),
    [3, 1, 2],
  );
  assert.equal(n.a[0], s.a[1]);
});
test('cross-parent moves preserve same-recipe identity and final mutations', () => {
  const s = snapshot({ a: { child: { x: 1 } }, b: { child: { x: 2 } } });
  const n = produce(s, (d) => {
    const c = d.a.child;
    d.b.child = c;
    d.a.child = { x: 9 };
    c.x = 3;
  });
  assert.equal(n.b.child.x, 3);
  assert.equal(n.a.child.x, 9);
  assert.equal(s.a.child.x, 1);
});
test('admitted DAGs are immutable; updates draft each occurrence independently', () => {
  const v = { x: 1 };
  const s = snapshot({ a: v, b: v });
  assert.equal(s.a, s.b);
  const n = produce(s, (d) => {
    d.a.x = 2;
  });
  assert.equal(n.b, s.b);
  assert.equal(n.a.x, 2);
  assert.equal(n.b.x, 1);
  const alias = produce(s, (d) => {
    d.b = d.a;
    d.a.x = 5;
  });
  assert.equal(alias.a, alias.b);
  assert.equal(alias.b.x, 5);
});
test('forward and inverse patches handle scalar changes, insertion, deletion and array splicing', () => {
  const s = snapshot({ x: 1, remove: 9, a: [{ n: 1 }, { n: 2 }], keep: { x: 1 } });
  const change = produceWithPatches(s, (d) => {
    d.x = 4;
    delete d.remove;
    d.add = undefined;
    d.a[0].n = 7;
    d.a.push({ n: 3 });
  });
  assert.equal(change.state.keep, s.keep);
  const forward = applyPatches(s, change.patches);
  assert.deepEqual(forward, change.state);
  assert.equal(forward.keep, s.keep);
  assert.deepEqual(applyPatches(forward, change.inversePatches), s);
  assert.ok(Object.isFrozen(change.patches) && change.patches.every((p) => Object.isFrozen(p) && Object.isFrozen(p.path)));
});
test('patches reproduce record key insertion order and distinguish absent/undefined', () => {
  const s = snapshot({ a: 1, b: undefined, c: 2, 0: 3 });
  const { state, patches, inversePatches } = produceWithPatches(s, (d) => {
    delete d.a;
    d.a = 1;
    delete d.b;
    d.new = undefined;
  });
  const n = applyPatches(s, patches);
  assert.deepEqual(Object.keys(n), Object.keys(state));
  assert.equal(Object.hasOwn(n, 'new'), true);
  assert.equal(Object.hasOwn(n, 'b'), false);
  const old = applyPatches(n, inversePatches);
  assert.deepEqual(Object.keys(old), Object.keys(s));
  assert.deepEqual(old, s);
});

test('array indices beyond one digit replay and undo under a one-unit string limit', () => {
  const cow = createCow({ maxStringLength: 1, maxArrayLength: 12 });
  const base = cow.snapshot(Array.from({ length: 11 }, (_, n) => ({ n })));
  // Reading slot 10 and editing its child produces a numeric path segment.
  const change = cow.produceWithPatches(base, (draft) => {
    draft[10].n = 40;
  });
  assert.deepEqual(change.patches, [{ op: 'set', path: [10, 'n'], value: 40 }]);
  const replayed = cow.applyPatches(base, change.patches);
  assert.deepEqual(replayed, change.state);
  assert.deepEqual(cow.applyPatches(replayed, change.inversePatches), base);

  const replaced = cow.produce(base, (draft) => {
    delete draft[10];
    draft[10] = { n: 80 };
  });
  assert.equal(replaced[10].n, 80);
  const inserted = cow.applyPatches(base, [{ op: 'splice', path: [], index: 10, deleteCount: 0, items: [{ n: 20 }] }]);
  assert.equal(inserted[11], base[10]);
  assert.equal(base[10].n, 10);
  assert.throws(
    () =>
      cow.produce(inserted, (d) => {
        d.push({ n: 0 });
      }),
    err('LIMIT'),
  );
  assert.throws(() => cow.applyPatches(base[10], [{ op: 'set', path: ['10'], value: 0 }]), err('LIMIT'));
});

test('record paths preserve literal names through admission, edits, forward and inverse replay', () => {
  const keys = ['', 'toString', 'hasOwnProperty', 'length', '01', '-0', '4294967295', 'a.b', 'a/b', '\u00e9', 'e\u0301'];
  const input = Object.fromEntries(keys.map((key) => [key, { n: 1 }]));
  const base = snapshot(input);
  const change = produceWithPatches(base, (draft) => {
    for (const key of keys) draft[key].n = 2;
  });
  assert.deepEqual(
    change.patches.map((patch) => patch.path),
    keys.map((key) => [key, 'n']),
  );
  const result = applyPatches(base, change.patches);
  assert.equal(Object.getPrototypeOf(result), null);
  assert.deepEqual(Object.keys(result), keys);
  for (const key of keys) assert.equal(result[key].n, 2);
  assert.deepEqual(applyPatches(result, change.inversePatches), base);
});
test('root arrays support splices and inverse patches', () => {
  const s = snapshot([1, 2, 3]);
  const change = produceWithPatches(s, (d) => {
    d.splice(1, 1, 7, 8);
  });
  assert.deepEqual(change.patches, [{ op: 'splice', path: [], index: 1, deleteCount: 1, items: [7, 8] }]);
  assert.deepEqual(applyPatches(s, change.patches), [1, 7, 8, 3]);
  assert.deepEqual(applyPatches(change.state, change.inversePatches), s);
});

test('generated splice payloads keep immutable rows in both replay directions', () => {
  const frozen = createCow({ autoFreeze: true });
  const base = frozen.snapshot([{ n: 1 }, { n: 2 }]);
  const input = { n: 3 };
  const change = frozen.produceWithPatches(base, (draft) => {
    draft.splice(0, 2, input);
  });
  input.n = 9;
  for (const [batch, rows] of [
    [change.patches, change.state],
    [change.inversePatches, base],
  ]) {
    const [patch] = batch;
    assert.equal(patch.op, 'splice');
    assert.ok([change, batch, patch, patch.path, patch.items].every(Object.isFrozen));
    assert.equal(patch.items.length, rows.length);
    for (const [index, row] of patch.items.entries()) {
      assert.equal(row, rows[index]);
      assert.equal(Reflect.set(row, 'n', 99), false);
    }
  }
  assert.equal(frozen.applyPatches(base, change.patches)[0].n, 3);
  assert.deepEqual(frozen.applyPatches(change.state, change.inversePatches), base);
});
test('array patch shifts preserve original element references', () => {
  const s = snapshot([{ x: 1 }, { x: 2 }, { x: 3 }, { x: 4 }]);
  const a = applyPatches(s, [{ op: 'splice', path: [], index: 1, deleteCount: 0, items: [{ x: 9 }, { x: 8 }] }]);
  assert.equal(a[3], s[1]);
  const b = applyPatches(a, [{ op: 'splice', path: [], index: 1, deleteCount: 3, items: [] }]);
  assert.deepEqual(
    b.map((x) => x.x),
    [1, 3, 4],
  );
  assert.equal(b[1], s[2]);
});
test('engine ownership is private and independent', () => {
  const a = createCow(),
    b = createCow();
  const s = a.snapshot({ x: 1 });
  assert.equal(a.isSnapshot(s), true);
  assert.equal(b.isSnapshot(s), false);
  assert.throws(() => b.produce(s, () => {}), err('OWNERSHIP'));
  assert.throws(() => a.produce(Object.freeze({ x: 1 }), () => {}), err('OWNERSHIP'));
  assert.deepEqual(b.snapshot(s), s);
  assert.notEqual(b.snapshot(s), s);
  assert.equal(
    create({ x: 1 }, (d) => {
      d.x++;
    }).x,
    2,
  );
});
test('round trip does not depend on original input prototype', () => {
  const s = snapshot({ child: { n: 2 } });
  const c = produceWithPatches(s, (d) => {
    d.child = { n: 3, new: true };
  });
  assert.deepEqual(values(applyPatches(s, c.patches)), { child: { n: 3, new: true } });
});
test('moving a deep draft to a shallow location does not retain an artificial depth limit', () => {
  const e = createCow({ maxDepth: 3 });
  const s = e.snapshot({ a: { b: {} }, x: {} });
  const n = e.produce(s, (d) => {
    d.x = d.a.b;
    delete d.a;
    d.x.child = { count: 1 };
    d.x.child.count++;
  });
  assert.equal(n.x.child.count, 2);
});

test('overlapping recipes sharing trap methods keep their drafts and revocation independent', () => {
  const base = snapshot({ item: { n: 1 } });
  let innerDraft;
  const first = produce(base, (outer) => {
    const outerItem = outer.item;
    const second = produce(base, (inner) => {
      innerDraft = inner.item;
      innerDraft.n = 3;
      outerItem.n = 2;
      assert.equal(innerDraft.n, 3);
    });
    assert.equal(second.item.n, 3);
    assert.throws(() => innerDraft.n, TypeError);
    assert.equal(outerItem.n, 2);
  });
  assert.equal(first.item.n, 2);
  assert.equal(base.item.n, 1);
});

test('an outer recipe can explicitly adopt the completed inner snapshot', () => {
  const account = snapshot({ balance: 100 });
  const base = snapshot({ account });
  let inner;
  const result = produce(base, (outer) => {
    outer.account.balance -= 20;
    inner = produce(account, (draft) => {
      draft.balance -= 5;
    });
    assert.equal(inner.balance, 95);
    assert.equal(outer.account.balance, 80);
    outer.account = inner;
  });
  assert.equal(result.account, inner);
  assert.equal(base.account.balance, 100);
});

test('owned subtrees can be independent bases in their own engine', () => {
  const owner = createCow(),
    foreign = createCow();
  const base = owner.snapshot({ child: { n: 1 } });
  assert.equal(owner.isSnapshot(base.child), true);
  assert.equal(owner.snapshot(base.child), base.child);
  assert.equal(foreign.isSnapshot(base.child), false);
  assert.throws(() => foreign.produce(base.child, () => {}), err('OWNERSHIP'));
  const child = owner.produce(base.child, (draft) => {
    draft.n = 2;
  });
  assert.equal(child.n, 2);
  assert.equal(base.child.n, 1);
});

test('an inner exception revokes its drafts and propagates only if the caller lets it escape', () => {
  const base = snapshot({ n: 1 });
  const failure = new Error('inner failure');
  let inner, outer;
  function fail(draft) {
    inner = draft;
    draft.n = 9;
    throw failure;
  }
  const recovered = produce(base, (draft) => {
    draft.n = 2;
    assert.throws(
      () => produce(base, fail),
      (e) => e === failure,
    );
    assert.throws(() => inner.n, TypeError);
    assert.equal(draft.n, 2);
  });
  assert.equal(recovered.n, 2);
  assert.throws(
    () =>
      produce(base, (draft) => {
        outer = draft;
        draft.n = 3;
        produce(base, fail);
      }),
    (e) => e === failure,
  );
  assert.throws(() => outer.n, TypeError);
  assert.throws(() => inner.n, TypeError);
  assert.equal(base.n, 1);
});

test('root replacement publishes a detached snapshot with one replayable and reversible operation', () => {
  const frozen = createCow({ autoFreeze: true });
  const base = frozen.snapshot({ user: 'Ada', cart: ['book'] });
  const input = { user: null, cart: [] };
  const change = frozen.replaceRoot(base, input);
  input.cart.push('later');
  assert.equal(base.user, 'Ada');
  assert.deepEqual(base.cart, ['book']);
  assert.deepEqual(values(change.state), { user: null, cart: [] });
  assert.deepEqual(change.patches, [{ op: 'replaceRoot', path: [], value: change.state }]);
  assert.deepEqual(change.inversePatches, [{ op: 'replaceRoot', path: [], value: base }]);
  for (const batch of [change.patches, change.inversePatches]) {
    assert.ok([change, batch, batch[0], batch[0].path, batch[0].value, batch[0].value.cart].every(Object.isFrozen));
  }
  assert.equal(frozen.applyPatches(base, change.patches), change.state);
  assert.equal(frozen.applyPatches(change.state, change.inversePatches), base);
  const same = frozen.replaceRoot(base, base);
  assert.equal(same.state, base);
  assert.deepEqual(same.patches, []);
  assert.deepEqual(same.inversePatches, []);
});

test('equal data in a distinct root is an explicit replacement, even with no field differences', () => {
  const base = snapshot({ count: 1 });
  const noEdit = produceWithPatches(base, () => {});
  assert.equal(noEdit.state, base);
  assert.deepEqual([noEdit.patches, noEdit.inversePatches], [[], []]);
  const replacement = snapshot({ count: 1 });
  const change = replaceRoot(base, replacement);
  assert.notEqual(change.state, base);
  assert.equal(change.state, replacement);
  assert.equal(change.patches.length, 1);
  assert.equal(change.inversePatches.length, 1);
  assert.equal(applyPatches(base, change.patches), replacement);
  assert.equal(applyPatches(replacement, change.inversePatches), base);
});

test('batch paths follow successive replacement roots and support array and record roots', () => {
  const cow = createCow();
  const base = cow.snapshot({ n: 1 });
  const change = cow.replaceRoot(base, [0]);
  const edited = cow.applyPatches(base, [
    { op: 'set', path: ['n'], value: 2 },
    ...change.patches,
    { op: 'splice', path: [], index: 1, deleteCount: 0, items: [7] },
  ]);
  assert.deepEqual(edited, [0, 7]);
  assert.deepEqual(change.state, [0]);
  assert.equal(base.n, 1);
  assert.equal(cow.applyPatches(base, [...change.patches, ...change.inversePatches]), base);
  const other = createCow();
  const copied = other.applyPatches(other.snapshot({}), change.patches);
  assert.deepEqual(copied, change.state);
  assert.notEqual(copied, change.state);
});

test('a completed inner call keeps its own result when the outer recipe aborts', () => {
  const base = snapshot({ n: 0 });
  const failure = new Error('outer failure');
  let inner, outerDraft, innerDraft;
  assert.throws(
    () =>
      produce(base, (d) => {
        outerDraft = d;
        d.n = 7;
        inner = produceWithPatches(base, (nested) => {
          innerDraft = nested;
          assert.equal(nested.n, 0);
          nested.n = 3;
        });
        assert.throws(() => innerDraft.n, TypeError);
        assert.equal(d.n, 7);
        throw failure;
      }),
    (e) => e === failure,
  );
  assert.throws(() => outerDraft.n, TypeError);
  assert.equal(base.n, 0);
  assert.equal(inner.state.n, 3);
  assert.equal(applyPatches(base, inner.patches).n, 3);
  assert.equal(applyPatches(inner.state, inner.inversePatches).n, 0);
});

test('supported scalar leaves retain their exact values through admission, edits and replay', () => {
  const leaves = [null, undefined, true, false, 0, -0, 0.125, -1, Number.MIN_VALUE, Number.MAX_VALUE, '', '🚀', '\uD800'];
  const external = Object.create(null);
  external.list = leaves;
  const base = snapshot(external);
  assert.equal(Object.getPrototypeOf(base), null);
  assert.equal(Object.getPrototypeOf(base.list), Array.prototype);
  for (const [i, value] of leaves.entries()) {
    assert.ok(Object.hasOwn(base.list, i));
    assert.ok(Object.is(base.list[i], value));
    assert.throws(() => snapshot(value), err('TYPE'));
    const change = produceWithPatches(base, (d) => {
      d.field = value;
    });
    const applied = applyPatches(base, change.patches);
    assert.ok(Object.hasOwn(applied, 'field'));
    assert.ok(Object.is(applied.field, value));
    assert.ok(!Object.hasOwn(applyPatches(applied, change.inversePatches), 'field'));
  }
  const signed = snapshot({ n: 0 });
  const change = produceWithPatches(signed, (d) => {
    d.n = -0;
  });
  assert.ok(Object.is(applyPatches(signed, change.patches).n, -0));
  assert.ok(Object.is(applyPatches(change.state, change.inversePatches).n, 0));
});

// Exercise each exposed method through the public draft. Each independent native
// array provides the expected return value, receiver identity and final contents.
const arrayCases = [
  ['at', (a) => a.at(-1)],
  ['concat', (a) => a.concat([7, 8])],
  ['copyWithin', (a) => a.copyWithin(1, 0, 3)],
  ['entries', (a) => [...a.entries()]],
  ['every', (a) => a.every((n) => n > 0)],
  ['fill', (a) => a.fill(9, -2)],
  ['filter', (a) => a.filter((n) => n === 2)],
  ['find', (a) => a.find((n) => n === 2)],
  ['findIndex', (a) => a.findIndex((n) => n === 2)],
  ['findLast', (a) => a.findLast((n) => n > 1)],
  ['findLastIndex', (a) => a.findLastIndex((n) => n === 2)],
  ['flat', (a) => a.flat()],
  ['flatMap', (a) => a.flatMap((n) => [n, -n])],
  [
    'forEach',
    (a) => {
      const seen = [];
      const result = a.forEach((value, i, receiver) => seen.push([value, i, receiver === a]));
      return [result, seen];
    },
  ],
  ['includes', (a) => a.includes(2, 1)],
  ['indexOf', (a) => a.indexOf(2, 1)],
  ['join', (a) => a.join('|')],
  ['keys', (a) => [...a.keys()]],
  ['lastIndexOf', (a) => a.lastIndexOf(2)],
  ['map', (a) => a.map((n, i) => n + i)],
  ['pop', (a) => a.pop()],
  ['push', (a) => a.push(0, 1)],
  ['reduce', (a) => a.reduce((acc, n) => acc * 10 + n, 0)],
  ['reduceRight', (a) => a.reduceRight((acc, n) => acc * 10 + n, 0)],
  ['reverse', (a) => a.reverse()],
  ['shift', (a) => a.shift()],
  ['slice', (a) => a.slice(1, -1)],
  ['some', (a) => a.some((n) => n === 2)],
  ['sort', (a) => a.sort((x, y) => x - y)],
  ['splice', (a) => a.splice(-2, 1, 6, 8)],
  ['toReversed', (a) => a.toReversed()],
  ['toSorted', (a) => a.toSorted((x, y) => x - y)],
  ['toSpliced', (a) => a.toSpliced(-2, 1, 9)],
  ['unshift', (a) => a.unshift(7, 9)],
  ['values', (a) => [...a.values()]],
  ['with', (a) => a.with(-1, 9)],
  [Symbol.iterator, (a) => [...a]],
];

for (const [method, invoke] of arrayCases) {
  test('draft arrays match native ' + String(method), () => {
    const fixtures = [[], [3], [3, 2, 1, 2]];
    if (method === 'flat') fixtures.push([[1, 2], [], [3]]);
    for (const input of fixtures) {
      const expected = input.slice();
      const base = snapshot(input);
      const change = produceWithPatches(base, (draft) => {
        if (typeof Array.prototype[method] !== 'function') {
          assert.equal(draft[method], undefined);
          return;
        }
        // Native with(-1, ...) on an empty array throws. Catching it leaves
        // this recipe able to finish and exercises the same case on the draft.
        if (method === 'with' && !input.length) {
          assert.throws(() => invoke(expected), RangeError);
          assert.throws(() => invoke(draft), RangeError);
          return;
        }
        const reference = invoke(expected);
        const actual = invoke(draft);
        assert.equal(actual === draft, reference === expected);
        assert.deepEqual(values(actual), reference);
      });
      assert.deepEqual(change.state, expected);
      assert.deepEqual(base, input);
      assert.deepEqual(applyPatches(base, change.patches), expected);
      assert.deepEqual(applyPatches(change.state, change.inversePatches), input);
    }
  });
}

test('array callbacks see temporary holes and edits through the active draft', () => {
  const base = snapshot([1, 2, 3]);
  const next = produce(base, (d) => {
    delete d[1];
    const visits = [];
    const mapped = d.map((n, i, receiver) => {
      visits.push(i);
      if (i === 0) receiver[2] = 9;
      return n;
    });
    assert.deepEqual(visits, [0, 2]);
    // eslint-disable-next-line no-sparse-arrays -- Native map preserves this hole.
    assert.deepEqual(mapped, [1, , 9]);
    assert.deepEqual([...d], [1, undefined, 9]);
    d[1] = 4;
  });
  assert.deepEqual(next, [1, 4, 9]);
  assert.deepEqual(base, [1, 2, 3]);
});

test('callback methods match native visits when a callback deletes, replaces and appends elements', () => {
  const methods = [
    'map',
    'flatMap',
    'filter',
    'forEach',
    'every',
    'some',
    'find',
    'findIndex',
    'findLast',
    'findLastIndex',
    'reduce',
    'reduceRight',
  ];
  const run = (rows, method) => {
    const visits = [];
    const visit = (value, index, receiver) => {
      assert.equal(receiver, rows);
      if (!visits.length) {
        const step = index === 0 ? 1 : -1;
        delete receiver[index + step];
        receiver[index + 2 * step] = 90;
        receiver.push(100);
      }
      visits.push([index, value]);
      // Keep short-circuiting methods visiting every original position.
      if (method === 'every' || method === 'filter') return true;
      return false;
    };
    const result =
      method === 'reduce' || method === 'reduceRight'
        ? rows[method]((total, value, index, receiver) => {
            visit(value, index, receiver);
            return total + value;
          }, 0)
        : rows[method](visit);
    // A recipe can observe temporary holes but must fill them before publication.
    for (let i = 0; i < rows.length; i++) if (!(i in rows)) rows[i] = -1;
    return { visits, result };
  };
  const base = snapshot([1, 2, 3, 4]);
  for (const method of methods) {
    if (typeof Array.prototype[method] !== 'function') continue;
    const ordinary = [...base];
    const expected = run(ordinary, method);
    const change = produceWithPatches(base, (draft) => {
      assert.deepEqual(run(draft, method), expected, method);
    });
    assert.deepEqual(change.state, ordinary, method);
    assert.deepEqual(applyPatches(base, change.patches), ordinary, method);
    assert.deepEqual(applyPatches(change.state, change.inversePatches), base, method);
  }
});

for (const method of ['sort', 'toSorted']) {
  test(method + ' preserves row edits when a comparator reorders and appends to the receiver', () => {
    if (typeof Array.prototype[method] !== 'function') return;
    const input = [
      { rank: 3, edits: 0 },
      { rank: 1, edits: 0 },
      { rank: 2, edits: 0 },
    ];
    const base = snapshot(input);
    const reorder = (rows) => {
      const first = rows[0];
      let entered = false;
      const sorted = rows[method]((a, b) => {
        if (!entered) {
          entered = true;
          rows.reverse();
          first.edits++;
          rows.push({ rank: 4, edits: 0 });
        }
        return a.rank - b.rank;
      });
      assert.ok(entered);
      assert.equal(
        sorted.find((row) => row.rank === 3),
        first,
      );
      return sorted.map((row) => [row.rank, row.edits]);
    };
    const ordinary = structuredClone(input);
    const expected = reorder(ordinary);
    const change = produceWithPatches(base, (draft) => {
      assert.deepEqual(reorder(draft), expected);
    });
    assert.deepEqual(values(change.state), ordinary);
    assert.deepEqual(values(base), input);
    assert.equal(
      change.state.find((row) => row.rank === 1),
      base[1],
    );
    assert.deepEqual(applyPatches(base, change.patches), change.state);
    assert.deepEqual(applyPatches(change.state, change.inversePatches), base);
  });
}

test('a sort finishes on its original array when its comparator replaces the parent field', () => {
  const base = snapshot({ rows: [{ rank: 2 }, { rank: 1 }] });
  let detached, originalRow;
  const change = produceWithPatches(base, (draft) => {
    detached = draft.rows;
    originalRow = detached[0];
    detached.sort((a, b) => {
      if (draft.rows === detached) {
        draft.rows = [{ rank: 9 }];
        originalRow.label = 'moved';
      }
      return a.rank - b.rank;
    });
    assert.equal(detached[1], originalRow);
    assert.equal(draft.rows[0].rank, 9);
    // Explicitly reattach one row. The other sorted row stays detached.
    draft.selected = originalRow;
  });
  assert.deepEqual(values(change.state), { rows: [{ rank: 9 }], selected: { rank: 2, label: 'moved' } });
  assert.deepEqual(values(base), { rows: [{ rank: 2 }, { rank: 1 }] });
  assert.throws(() => detached.length, TypeError);
  assert.throws(() => originalRow.rank, TypeError);
  assert.deepEqual(applyPatches(base, change.patches), change.state);
  assert.deepEqual(applyPatches(change.state, change.inversePatches), base);
});

test('rows obtained through array copies, callbacks and iterators follow draft lifetime', () => {
  const base = snapshot([{ n: 1 }, { n: 2 }]);
  let copied, visited, iterator;
  const next = produce(base, (d) => {
    copied = d.slice();
    visited = d.find((row) => row.n === 1);
    iterator = d.values();
    assert.equal(iterator.next().value, visited);
    assert.equal(copied[0], visited);
    copied[0].n = 8;
    assert.equal(d[0].n, 8);
  });
  assert.equal(base[0].n, 1);
  assert.equal(next[0].n, 8);
  assert.equal(next[1], base[1]);
  assert.throws(() => visited.n, TypeError);
  assert.throws(() => copied[1].n, TypeError);
  assert.throws(() => iterator.next(), TypeError);
});

test('draft array indices and length can change while the published array must be dense', () => {
  const base = snapshot([1, 2]);
  const next = produce(base, (d) => {
    assert.equal(Array.isArray(d), true);
    assert.equal(Object.getPrototypeOf(d), null);
    for (const key of ['constructor', 'toString', 'toLocaleString', Symbol.unscopables]) {
      assert.equal(d[key], undefined);
      assert.equal(key in d, false);
    }
    assert.throws(() => {
      d['01'] = 7;
    }, err('KEY'));
    assert.throws(() => {
      d.extra = 7;
    }, err('KEY'));
    assert.throws(() => {
      d.length = '1';
    }, err('TYPE'));
    d.length = 1;
    d.length = 2;
    assert.equal(1 in d, false);
    d[1] = undefined;
    assert.equal(1 in d, true);
  });
  assert.deepEqual(next, [1, undefined]);
  assert.throws(
    () =>
      produce(base, (d) => {
        d.length++;
      }),
    err('TYPE'),
  );
  assert.deepEqual(base, [1, 2]);
});

test('a detached subtree and its child can rejoin through different paths', () => {
  const branch = { item: { n: 1 } };
  const base = snapshot({ first: branch, second: branch });
  const change = produceWithPatches(base, (d) => {
    const held = d.first;
    const item = held.item;
    delete d.first;
    item.n = 2;
    assert.equal(d.second.item.n, 1);
    d.moved = held;
    d.shortcut = item;
    d.shortcut.n++;
    assert.equal(d.moved.item, item);
    assert.equal(d.moved.item.n, 3);
  });
  const next = change.state;
  assert.equal(base.first, base.second);
  assert.equal(base.first.item.n, 1);
  assert.equal(next.second, base.second);
  assert.equal(next.shortcut, next.moved.item);
  assert.equal(next.shortcut.n, 3);

  // The explicit link survived in the published snapshot. On the next call
  // each occurrence once again starts as an independently editable path.
  const later = produce(next, (d) => {
    d.shortcut.n++;
  });
  assert.equal(later.shortcut.n, 4);
  assert.equal(later.moved, next.moved);
  assert.equal(later.moved.item.n, 3);
  const replayed = applyPatches(base, change.patches);
  assert.deepEqual(replayed, next);
  assert.deepEqual(applyPatches(replayed, change.inversePatches), base);
});

test('patches for an owned child array replay and undo relative to that child', () => {
  const cow = createCow();
  const parent = cow.snapshot({ accounts: [{ balance: 100 }, { balance: 20 }] });
  const accounts = cow.snapshot(parent.accounts);
  assert.equal(accounts, parent.accounts);
  const change = cow.produceWithPatches(accounts, (draft) => {
    draft[0].balance -= 5;
  });
  assert.deepEqual(change.patches, [{ op: 'set', path: [0, 'balance'], value: 95 }]);
  assert.equal(change.state[1], accounts[1]);
  const replayed = cow.applyPatches(accounts, change.patches);
  assert.deepEqual(replayed, change.state);
  assert.deepEqual(cow.applyPatches(replayed, change.inversePatches), accounts);
  assert.equal(parent.accounts, accounts);
  assert.equal(parent.accounts[0].balance, 100);
});

test('assigning an owned child back detaches the previously read draft edge', () => {
  for (const limits of [{}, { maxAllocationSlots: 4096 }]) {
    const cow = createCow(limits);
    for (const key of [0, 'a']) {
      const base = cow.snapshot(key === 0 ? [{ x: 1 }] : { a: { x: 1 } });
      const change = cow.produceWithPatches(base, (d) => {
        const detached = d[key];
        d[key] = base[key];
        detached.x = 99;
      });
      assert.equal(change.state, base);
      assert.deepEqual(change.patches, []);
      assert.deepEqual(change.inversePatches, []);
      const next = cow.produce(base, (d) => {
        const first = d[key];
        d[key] = base[key];
        const live = d[key];
        assert.notEqual(first, live);
        d[key] = live;
        live.x = 2;
        first.x = 3;
      });
      assert.equal(next[key].x, 2);
    }
  }
});

test('splice replay moves owned rows within its allowance and preserves earlier edits', () => {
  const cow = createCow({ maxAllocationSlots: 1250 });
  const row = cow.snapshot({ x: 1 });
  const base = cow.snapshot(Array(100).fill(row));
  const result = cow.applyPatches(base, [
    { op: 'set', path: [50, 'x'], value: 2 },
    { op: 'splice', path: [], index: 0, deleteCount: 0, items: [null] },
  ]);
  assert.equal(result.length, 101);
  assert.equal(result[1], row);
  assert.equal(result[51].x, 2);
  assert.equal(result[52], row);
  assert.equal(base[50], row);
});
