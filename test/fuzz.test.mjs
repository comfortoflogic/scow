import { plain, run } from './reference-edits.mjs';
import { test } from 'vite-plus/test';
import assert from 'node:assert/strict';
import { snapshot, replaceRoot, produceWithPatches, applyPatches, CowError } from '../dist/index.mjs';
function rng(seed) {
  let x = seed >>> 0;
  return (n) => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return (x >>> 0) % n;
  };
}
test('2,000 deterministic randomized transactions agree with a mutable reference model and round-trip patches', () => {
  const rand = rng(0xc0ffee);
  let state = snapshot({
    items: [
      { n: 1, nested: { flag: false } },
      { n: 2, nested: { flag: true } },
    ],
    props: {},
    untouched: { value: 42 },
  });
  let ref = plain(state);
  const initialUntouched = state.untouched;
  for (let round = 0; round < 2000; round++) {
    const ops = Array.from({ length: 1 + rand(12) }, () => [rand(20), rand(30), rand(100)]);
    const before = plain(state);
    try {
      for (const op of ops) run(ref, op);
      const change = produceWithPatches(state, (draft) => {
        for (const op of ops) run(draft, op);
      });
      assert.deepEqual(plain(change.state), ref);
      assert.deepEqual(plain(state), before);
      assert.equal(change.state.untouched, initialUntouched);
      const applied = applyPatches(state, change.patches);
      assert.deepEqual(applied, change.state);
      assert.deepEqual(Object.keys(applied.props), Object.keys(change.state.props));
      assert.deepEqual(applyPatches(applied, change.inversePatches), state);
      state = change.state;
    } catch (e) {
      throw new Error(`Seed c0ffee, round ${round}, ops ${JSON.stringify(ops)}`, { cause: e });
    }
  }
});
test('1,000 randomized invalid batches reject without publishing earlier successful operations', () => {
  const rand = rng(0x5151);
  const s = snapshot({ balance: 100, a: [{ n: 1 }, { n: 2 }] });
  for (let i = 0; i < 1000; i++) {
    const valid = { op: 'set', path: ['balance'], value: rand(100) };
    const invalid = [
      { op: 'set', path: ['a', rand(100) + 2, 'n'], value: 0 },
      { op: 'set', path: ['a', rand(2), ['__proto__', 'constructor', 'prototype'][rand(3)]], value: {} },
      { op: 'remove', path: ['a', rand(2), 'missing'] },
      { op: 'splice', path: ['a'], index: rand(100) + 3, deleteCount: 0, items: [] },
      { op: 'set', path: ['a', String(rand(2)), 'n'], value: 0 },
      { op: 'set', path: ['a', rand(2), 'n'], value: new Map() },
    ][rand(6)];
    assert.throws(() => applyPatches(s, [valid, invalid]), CowError);
    assert.equal(s.balance, 100);
    assert.equal(s.a[0].n, 1);
  }
});

test('successive replacements replay and undo across array and record roots', () => {
  const rand = rng(0x7003);
  const initial = snapshot({});
  let state = initial;
  const forward = [],
    undo = [];
  for (let i = 0; i < 128; i++) {
    const rows = Array.from({ length: rand(8) }, () => ({ n: rand(100) }));
    const model = rand(2) ? { rows } : rows;
    const change = replaceRoot(state, model);
    assert.deepEqual(plain(applyPatches(state, change.patches)), model);
    assert.equal(applyPatches(change.state, change.inversePatches), state);
    forward.push(...change.patches);
    undo.unshift(...change.inversePatches);
    state = change.state;
  }
  assert.equal(applyPatches(initial, forward), state);
  assert.equal(applyPatches(state, undo), initial);
});

// Rows are leaves in this model. Starting a recipe eagerly copies each path
// into an independent working row. Explicit links and saved handles then use
// ordinary JS references. No proxies or engine bookkeeping enter the oracle.
function editRows(rows, steps) {
  let held = rows[0];
  for (const [action, from, to, value] of steps) {
    switch (action) {
      case 'hold':
        held = rows[from];
        break;
      case 'link':
        rows[to] = rows[from];
        break;
      case 'replace':
        rows[from] = { n: value };
        break;
      case 'edit':
        rows[from].n = value;
        break;
      case 'editHeld':
        held.n = value;
        break;
      case 'attach':
        rows[to] = held;
        break;
      case 'move':
        rows.splice(to, 0, rows.splice(from, 1)[0]);
        break;
    }
  }
}

function expectedRows(base, steps) {
  const working = base.map((row) => ({ n: row.n }));
  const origins = new Map(working.map((row, i) => [row, base[i]]));
  editRows(working, steps);
  // A row whose final value matches its own origin can keep that exact
  // published row. New or edited rows share only through an explicit link.
  return working.map((row) => {
    const original = origins.get(row);
    return original && original.n === row.n ? original : row;
  });
}

test('1,000 generated recipes preserve path edits, explicit links and detached handles', () => {
  const seed = 0xa11a5,
    random = rng(seed);
  const actions = ['hold', 'link', 'replace', 'edit', 'editHeld', 'attach', 'move'];
  const shared = { n: 0 };
  // The third row is equal in value but independently allocated.
  let model = [shared, shared, { n: 0 }, { n: 1 }];
  let state = snapshot(model);
  for (let round = 0; round < 1000; round++) {
    const steps = Array.from({ length: 1 + random(16) }, () => [actions[random(actions.length)], random(4), random(4), random(3)]);
    try {
      const expected = expectedRows(model, steps);
      const change = produceWithPatches(state, (draft) => editRows(draft, steps));
      assert.deepEqual(plain(change.state), expected);
      assert.deepEqual(plain(state), model);
      assert.equal(
        change.state === state,
        expected.every((row, i) => row === model[i]),
      );
      for (let i = 0; i < expected.length; i++) {
        for (let j = 0; j < expected.length; j++) {
          assert.equal(change.state[i] === state[j], expected[i] === model[j]);
          assert.equal(change.state[i] === change.state[j], expected[i] === expected[j]);
        }
      }
      // Replay promises the same data. The recipe's reference relationships
      // are checked above, independently of the shape chosen for the patches.
      const replayed = applyPatches(state, change.patches);
      assert.deepEqual(plain(replayed), expected);
      assert.deepEqual(plain(applyPatches(replayed, change.inversePatches)), model);
      model = expected;
      state = change.state;
    } catch (e) {
      throw new Error(`Seed ${seed}, round ${round}, steps ${JSON.stringify(steps)}`, { cause: e });
    }
  }
});
