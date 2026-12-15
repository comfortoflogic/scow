import { test } from 'vite-plus/test';
import assert from 'node:assert/strict';
import { createCow } from '../dist/index.mjs';

const init = (cow, input) => cow.create(input, () => {});
const wire = (p) => JSON.parse(JSON.stringify(p));

test('create detaches Set input and freezes members while snapshot remains strict', () => {
  const cow = createCow({ autoFreeze: true });
  const raw = { id: 1 };
  const input = { users: new Set([raw]), stable: { flag: true } };
  const a = init(cow, input);
  raw.id++;
  input.users.clear();
  const [first] = a.users;
  assert.equal(first.id, 1);
  assert.ok(Object.isFrozen(a.users) && Object.isFrozen(first));
  assert.throws(() => Set.prototype.add.call(a.users, 9), TypeError);
  for (const data of [input, a, a.users]) assert.throws(() => cow.snapshot(data), { code: 'TYPE' });
  let member, iterator, add;
  const b = cow.produce(a, (d) => {
    iterator = d.users.values();
    member = iterator.next().value;
    member.id++;
    add = d.users.add;
    assert.equal(add({ id: 3 }), d.users);
    assert.ok(d.users.has(member));
    assert.deepEqual(
      [...iterator].map((v) => v.id),
      [3],
    );
  });
  assert.equal(b.stable, a.stable);
  assert.equal(first.id, 1);
  assert.deepEqual(
    [...b.users].map((x) => x.id),
    [2, 3],
  );
  assert.throws(() => member.id);
  assert.throws(() => add(4));
  assert.equal(
    cow.produce(b, (d) => {
      for (const v of d.users) {
        const before = v.id;
        v.id++;
        v.id = before;
      }
    }),
    b,
  );
});

test('native Set methods use insertion order, live iteration and revocation', () => {
  const cow = createCow();
  const base = init(cow, new Set([1, 2]));
  let iterator;
  const change = cow.produceWithPatches(base, (d) => {
    iterator = d.entries();
    assert.deepEqual(iterator.next().value, [1, 1]);
    d.clear();
    d.add(3).add(3).add(4);
    assert.deepEqual(iterator.next().value, [3, 3]);
    const seen = [];
    d.forEach((v, k, s) => {
      assert.equal(v, k);
      assert.equal(s, d);
      seen.push(v);
    });
    assert.deepEqual(seen, [3, 4]);
  });
  assert.throws(() => iterator.next());
  assert.deepEqual([...change.state], [3, 4]);
  assert.deepEqual([...cow.applyPatches(base, wire(change.patches))], [3, 4]);
  assert.deepEqual([...cow.applyPatches(change.state, wire(change.inversePatches))], [1, 2]);
});

test('forward and inverse Set patches use recipient positions for equal-looking members', () => {
  const sender = createCow(),
    receiver = createCow();
  const fresh = () => ({ users: new Set([{ x: 1 }, { x: 1 }, { x: 2 }]) });
  const base = init(sender, fresh()),
    other = init(receiver, fresh());
  const change = sender.produceWithPatches(base, (d) => {
    [...d.users][1].x = 9;
  });
  const result = receiver.applyPatches(other, wire(change.patches));
  const entries = [...result.users],
    old = [...other.users];
  assert.deepEqual(
    entries.map((v) => v.x),
    [1, 9, 2],
  );
  assert.equal(entries[0], old[0]);
  assert.equal(entries[2], old[2]);
  assert.deepEqual(
    [...receiver.applyPatches(result, wire(change.inversePatches)).users].map((v) => v.x),
    [1, 1, 2],
  );
  assert.throws(
    () => receiver.applyPatches(other, [...change.patches, { op: 'splice', path: ['users'], index: 5, deleteCount: 0, items: [] }]),
    { code: 'PATCH' },
  );
  assert.equal([...other.users][1].x, 1);
});

test('Set patches encode newly introduced nested Sets and permit ordinary marker-like keys', () => {
  const cow = createCow(),
    receiver = createCow();
  const plain = { rows: [], '~set': [] };
  const a = cow.snapshot(plain);
  const b = init(cow, { rows: [{ nested: new Set([new Set([3]), 4]) }], '~set': [] });
  const back = receiver.applyPatches(receiver.snapshot(plain), wire(cow.diff(a, b)));
  const [inner, scalar] = back.rows[0].nested;
  assert.ok(inner.has(3));
  assert.equal(scalar, 4);
  assert.ok(Array.isArray(back['~set']));
  const root = init(cow, new Set([new Set([2])]));
  const swapped = receiver.applyPatches(back, wire(cow.diff(b, root)));
  assert.deepEqual(
    [...swapped].map((entry) => [...entry]),
    [[2]],
  );
  let calls = 0;
  assert.throws(
    () =>
      receiver.applyPatches(back, [{ op: 'replaceRoot', path: [], value: [1, 1], sets: [[]] }], {
        authorize: () => {
          calls++;
          return true;
        },
      }),
    { code: 'PATCH' },
  );
  assert.equal(calls, 0);
});

test('Set import, cancellation, cycles and failed edits leave the base intact', () => {
  const cow = createCow();
  const cyclic = new Set();
  cyclic.add(cyclic);
  assert.throws(() => init(cow, cyclic), { code: 'CYCLE' });
  const a = init(cow, new Set([1]));
  assert.throws(
    () =>
      cow.produce(a, (d) => {
        d.add(d);
      }),
    { code: 'CYCLE' },
  );
  assert.throws(() => init(createCow({ maxArrayLength: 1 }), new Set([1, 2])), { code: 'LIMIT' });
  const signal = { aborted: false };
  let captured;
  assert.throws(
    () =>
      cow.produce(
        a,
        (d) => {
          captured = d.add;
          d.add(2);
          signal.aborted = true;
        },
        { signal },
      ),
    { code: 'CANCELLED' },
  );
  assert.throws(() => captured(3), { code: 'DRAFT' });
  assert.deepEqual([...a], [1]);
});

test('deleting then reinserting an edited draft keeps its edits and moves the member to the tail', () => {
  const cow = createCow(),
    base = init(cow, new Set([{ x: 1 }, { x: 2 }]));
  const next = cow.produce(base, (d) => {
    const first = d.values().next().value;
    first.x = 9;
    d.delete(first);
    d.add(first);
    assert.ok(d.has(first));
  });
  assert.deepEqual(
    [...next].map((v) => v.x),
    [2, 9],
  );
  assert.deepEqual(
    [...base].map((v) => v.x),
    [1, 2],
  );
});

test('schema comparison observes Set member order and contents', () => {
  const cow = createCow(),
    base = init(cow, new Set([1, 2]));
  const check = (value) =>
    cow.applyPatches(base, [], { schema: { '~standard': { version: 1, vendor: 'test', validate: () => ({ value }) } } });
  assert.equal(check(new Set([1, 2])), base);
  for (const value of [new Set([2, 1]), {}]) assert.throws(() => check(value), { code: 'SCHEMA' });
});

test('create recipe can identify raw input members during admission', () => {
  const cow = createCow(),
    raw = { id: 1 };
  const next = cow.create(new Set([raw]), (draft) => {
    assert.equal(draft.has(raw), true);
    draft.add(raw);
    assert.equal(draft.size, 1);
    assert.ok(draft.delete(raw));
    draft.add(raw);
  });
  assert.equal(next.has(raw), false);
  assert.equal([...next][0].id, 1);
});

test('independent equal Sets diff empty and an object field edit preserves the receiver sibling', () => {
  const cow = createCow();
  const fresh = () =>
    init(
      cow,
      new Set([
        { x: 1, details: { kept: true } },
        { x: 2, details: { kept: true } },
      ]),
    );
  const base = fresh(),
    other = fresh();
  assert.deepEqual(cow.diff(base, other), []);
  const change = cow.produceWithPatches(base, (d) => {
    d.values().next().value.x = 4;
  });
  assert.deepEqual(change.patches, [{ op: 'set', path: [0, 'x'], value: 4 }]);
  const next = cow.applyPatches(other, wire(change.patches));
  assert.equal([...next][0].details, [...other][0].details);
  assert.equal([...next][1], [...other][1]);
});

test('mixed native Set recipes and detached replay match insertion order across 100 batches', () => {
  const sender = createCow(),
    receiver = createCow();
  let seed = 2179;
  const draw = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0);
  let expected = new Set([1, { id: 2 }, 3]),
    state = init(sender, expected),
    replica = init(receiver, expected);
  const values = (s) => Array.from(s, (v) => (typeof v === 'object' ? { id: v.id } : v));
  for (let batch = 0; batch < 100; batch++) {
    const actions = Array.from({ length: 6 }, () => [draw() >>> 16, draw() >>> 16]);
    const edit = (s) => {
      for (const [command, n] of actions) {
        const member = Array.from(s)[n % Math.max(1, s.size)];
        switch (command % 7) {
          case 0:
            s.delete(member);
            break;
          case 1:
            s.add(n % 9);
            break;
          case 2:
            s.add({ id: n % 9 });
            break;
          case 3:
            if (typeof member === 'object') member.id++;
            break;
          case 4:
            if (s.delete(member)) s.add(member);
            break;
          case 5:
            if (n % 12 === 0) s.clear();
            break;
          default:
            if (s.has(member)) s.add(member);
        }
      }
    };
    const previous = values(expected);
    edit(expected);
    const change = sender.produceWithPatches(state, edit);
    const next = receiver.applyPatches(replica, wire(change.patches));
    assert.deepEqual(values(next), values(expected));
    assert.deepEqual(values(change.state), values(expected));
    assert.deepEqual(values(receiver.applyPatches(next, wire(change.inversePatches))), previous);
    assert.deepEqual(values(state), previous);
    state = change.state;
    replica = next;
  }
});

test('paged patch admission keeps its plain-value contract', () => {
  const pages = createCow().createPagedSequence([1]);
  let called = false;
  assert.throws(
    () =>
      pages.applyPatches([{ op: 'replaceRoot', path: [], value: [[[2]]], sets: [[0, 0]] }], {
        authorize() {
          called = true;
          return true;
        },
      }),
    { code: 'PATCH' },
  );
  assert.equal(called, false);
  assert.deepEqual(pages.toArray(), [1]);
});

test('Set stays isolated, ordered, and patch-compatible across the 256->257 promotion boundary', async () => {
  const factories = [createCow];
  try {
    const v8Mod = await import('../dist/v8/index.mjs');
    if (typeof v8Mod.createCow === 'function') factories.push(v8Mod.createCow);
  } catch {
    // dist/v8/index.mjs is optional in minimal single-bundle builds.
  }
  const toIds = (s) => [...s.items].map((v) => (typeof v === 'object' && v !== null ? v.id : v));

  for (const makeCow of factories) {
    const sender = makeCow();
    const receiver = makeCow();
    const rawItems = Array.from({ length: 255 }, (_, i) => (i % 10 === 0 ? { id: i } : i));
    const s255 = init(sender, { items: new Set(rawItems) });
    const r255 = init(receiver, { items: new Set(rawItems) });
    const ids255 = Array.from({ length: 255 }, (_, i) => i);

    assert.equal(s255.items.size, 255);
    assert.deepEqual(toIds(s255), ids255);
    assert.throws(() => Set.prototype.add.call(s255.items, 999), TypeError);
    assert.throws(() => Set.prototype.delete.call(s255.items, 1), TypeError);

    // 255 -> 256 (at limit)
    const c256 = sender.produceWithPatches(s255, (d) => {
      d.items.add({ id: 255 });
    });
    const s256 = c256.state;
    const r256 = receiver.applyPatches(r255, wire(c256.patches));
    assert.equal(s256.items.size, 256);
    assert.deepEqual(toIds(s256), [...ids255, 255]);
    assert.deepEqual(toIds(r256), toIds(s256));
    assert.deepEqual(toIds(receiver.applyPatches(r256, wire(c256.inversePatches))), ids255);

    // In-place object edit + delete below the promotion boundary
    const cEditSmall = sender.produceWithPatches(s256, (d) => {
      for (const item of d.items) {
        if (typeof item === 'object' && item.id === 10) item.id = 1010;
      }
      d.items.delete(1);
    });
    const expectedSmall = [...ids255, 255].filter((x) => x !== 1).map((x) => (x === 10 ? 1010 : x));
    assert.deepEqual(toIds(cEditSmall.state), expectedSmall);
    assert.deepEqual(toIds(s256), [...ids255, 255]);
    const rEditSmall = receiver.applyPatches(r256, wire(cEditSmall.patches));
    assert.deepEqual(toIds(rEditSmall), expectedSmall);
    assert.deepEqual(toIds(receiver.applyPatches(rEditSmall, wire(cEditSmall.inversePatches))), toIds(s256));

    // 256 -> 257 (single-append promotion to persistent CHAMP trie on V8)
    const c257 = sender.produceWithPatches(s256, (d) => {
      d.items.add(256);
    });
    const s257 = c257.state;
    const r257 = receiver.applyPatches(r256, wire(c257.patches));
    assert.equal(s257.items.size, 257);
    assert.deepEqual(toIds(s257), [...ids255, 255, 256]);
    assert.deepEqual(toIds(r257), toIds(s257));
    assert.deepEqual(toIds(receiver.applyPatches(r257, wire(c257.inversePatches))), toIds(s256));
    assert.throws(() => Set.prototype.add.call(s257.items, 999), TypeError);

    // Multi-append across 255 -> 262 + in-place edit + delete across boundary
    const cCross = sender.produceWithPatches(s255, (d) => {
      for (const item of d.items) {
        if (typeof item === 'object' && item.id === 20) item.id = 2020;
      }
      d.items.delete(2);
      for (let i = 255; i < 263; i++) d.items.add(i === 260 ? { id: 260 } : i);
    });
    const expectedCross = [...ids255.filter((x) => x !== 2).map((x) => (x === 20 ? 2020 : x)), 255, 256, 257, 258, 259, 260, 261, 262];
    assert.equal(cCross.state.items.size, 262);
    assert.deepEqual(toIds(cCross.state), expectedCross);
    assert.deepEqual(toIds(s255), ids255);
    const rCross = receiver.applyPatches(r255, wire(cCross.patches));
    assert.deepEqual(toIds(rCross), expectedCross);
    assert.deepEqual(toIds(receiver.applyPatches(rCross, wire(cCross.inversePatches))), ids255);

    // Edit & delete after promotion (> 256 -> < 256)
    const cShrink = sender.produceWithPatches(cCross.state, (d) => {
      for (let i = 255; i < 263; i++) d.items.delete(i);
      for (const item of d.items) {
        if (typeof item === 'object' && item.id === 260) d.items.delete(item);
        else if (typeof item === 'object' && item.id === 30) item.id = 3030;
      }
    });
    const expectedShrink = ids255.filter((x) => x !== 2).map((x) => (x === 20 ? 2020 : x === 30 ? 3030 : x));
    assert.equal(cShrink.state.items.size, 254);
    assert.deepEqual(toIds(cShrink.state), expectedShrink);
    assert.deepEqual(toIds(cCross.state), expectedCross);
    const rShrink = receiver.applyPatches(rCross, wire(cShrink.patches));
    assert.deepEqual(toIds(rShrink), expectedShrink);
    assert.deepEqual(toIds(receiver.applyPatches(rShrink, wire(cShrink.inversePatches))), expectedCross);
  }
});
