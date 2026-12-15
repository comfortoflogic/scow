import { test } from 'vite-plus/test';
import assert from 'node:assert/strict';
import { build, defaultClientConditions, parseAst } from 'vite-plus';
import { scowCompiler, scowOxcCompiler } from '@comfortoflogic/scow/compiler';
import { preparePlan, executeCompiled } from '@comfortoflogic/scow/compiled-runtime';
import { createCow, snapshot, produce, isSnapshot } from '@comfortoflogic/scow';

test('Oxc adapter passes emitted JavaScript and its filename to the host and ignores recovered trees', () => {
  // Exercise the adapter contract with the project's build parser. Oxc
  // itself is supplied by the consuming build and is no package dependency.
  const source = '/* 🐄 */ import { produce } from "@comfortoflogic/scow"; export const edit = s => produce(s, d => { d.x++; });';
  const filename = 'entry.ts';
  let calls = 0;
  const plugin = scowOxcCompiler((id, code, options) => {
    calls++;
    assert.equal(id, filename);
    assert.equal(code, source);
    assert.deepEqual(options, { lang: 'js', sourceType: 'module' });
    return { errors: [], program: parseAst(code) };
  });
  assert.equal(plugin.transform('export const x = 1;', filename), null);
  assert.deepEqual(plugin.transform(source, filename), scowCompiler().transform.call({ parse: parseAst }, source, filename));
  assert.equal(calls, 1);
  let reads = 0;
  const recovered = scowOxcCompiler(() => ({
    errors: [{}],
    get program() {
      reads++;
      return parseAst(source);
    },
  }));
  assert.equal(recovered.transform(source, filename), null);
  assert.equal(reads, 0);
  assert.equal(
    scowOxcCompiler(() => {
      throw Error('host parse failed');
    }).transform(source, filename),
    null,
  );
});

// The package fixture uses the real build host's ESTree parser and normal
// package resolution. A bundled virtual entry keeps emitted code off disk.
async function checkBundledRecipes(plugin, v8 = false) {
  const source = `
    /* Verify source offsets after a non-ASCII character 🐄. */
    import { produce as edit, snapshot, isSnapshot } from '@comfortoflogic/scow';
    const unused = {}; void unused.edit;
    const old = snapshot({ a: 0, b: 0, c: 1, active: true, rows: [1], user: { name: 'before', obsolete: true } });
    const first = edit(old, (d => { if (d.active) d.user.name = 'after'; else d.user.name = 'never'; }),);
    const second = edit(first, d => { delete d.user.obsolete; });
    const third = edit(second, d => { d.rows.push(2); });
    const fourth = edit(third, d => { d.rows.pop(); });
    const signed = edit(fourth, d => { d.a = -1; d.b = -0; d.c = undefined; });
    const rootInc = edit(signed, d => { d.a++; });
    const itemInc = edit(rootInc, d => { if (d.active) ++d.rows[0]; });
    const numeric = edit(itemInc, d => { d.rows[0] += 1; });
    const text = edit(itemInc, d => { d.user.name += 1; });
    const shifted = edit(itemInc, d => { d.rows.shift(); });
    let calls = 0;
    const fallback = edit(fourth, d => { calls++; d.rows[0] = calls; });
    export const result = [first.user.name, second.user.obsolete, third.rows.length,
      fourth.rows.length, calls, isSnapshot(first), old.rows === first.rows, fallback === fourth, signed.a, Object.is(signed.b, -0), Object.hasOwn(signed, "c") && typeof signed.c === 'undefined',
      rootInc.a, itemInc.rows[0], signed.rows[0], itemInc.user === signed.user, shifted.rows.length, shifted.user === itemInc.user,
      numeric.rows[0], text.user.name, text.rows === itemInc.rows];
  `;
  let transformed;
  const hostPlugin = {
    ...plugin,
    transform(code, id) {
      const out = plugin.transform.call(this, code, id);
      if (id.endsWith('fixture.mjs')) transformed = out?.code;
      return out;
    },
  };
  const entry = process.cwd() + '/fixture.mjs';
  const built = await build({
    configFile: false,
    logLevel: 'silent',
    resolve: { conditions: v8 ? [...defaultClientConditions, 'scow-v8'] : defaultClientConditions },
    plugins: [
      {
        name: 'fixture',
        resolveId(id) {
          return id === entry ? id : null;
        },
        load(id) {
          return id === entry ? source : null;
        },
      },
      hostPlugin,
    ],
    build: { write: false, minify: false, lib: { entry, formats: ['es'], fileName: 'fixture' } },
  });
  assert.match(transformed, /__cowSite4/);
  assert.match(transformed, /calls\+\+/);
  assert.equal(transformed.match(/"op":"increment"/g)?.length, 4);
  assert.equal(transformed.match(/"op":"shift"/g)?.length, 1);
  const chunk = (Array.isArray(built) ? built[0] : built).output.find((v) => v.type === 'chunk');
  // Assert what the consumer resolved. Behavior alone would pass if both
  // exports accidentally pointed to the default build under either condition.
  const dist = process.cwd() + (v8 ? '/dist/v8/' : '/dist/');
  for (const entry of ['index.mjs', 'compiled-runtime.mjs']) assert.ok(Object.hasOwn(chunk.modules, dist + entry), entry);
  const mod = await import('data:text/javascript;base64,' + Buffer.from(chunk.code).toString('base64'));
  assert.deepEqual(mod.result, ['after', undefined, 2, 1, 1, true, true, true, -1, true, true, 0, 2, 1, true, 0, true, 3, 'after1', true]);
}

test('host plugin compiles assignment, delete, conditionals and array methods end to end', () => checkBundledRecipes(scowCompiler()));
test('scow-v8 resolves the matching snapshot and compiled recipe entries', () => checkBundledRecipes(scowCompiler(), true));

// A consumer with Oxc installed can run the exact same fixture against that
// parser. The ordinary suite exercises the adapter contract without Oxc.
if (process.env.OXC_PARSER) {
  test('host-supplied Oxc parser builds and runs the same recipes', async () => {
    const { parseSync } = await import(process.env.OXC_PARSER);
    await checkBundledRecipes(scowOxcCompiler(parseSync));
  });
}

test('unsupported syntax and shadowed bindings stay on the original recipe path', () => {
  const plugin = scowCompiler();
  for (const body of [
    'export const f = s => edit(s, d => d.rows.shift());',
    'export const f = s => edit(s, d => { return d.rows.shift(); });',
    'export const f = s => edit(s, d => { d.rows.shift(); d.x = 1; });',
    'export const f = s => edit(s, d => { d.rows.shift(getValue()); });',
    'export const f = s => edit(s, d => { d[key()].shift(); });',
    'export const f = s => edit(s, d => { if (d.flag) d.rows.shift(); });',
    'export const f = s => edit(s, d => { d.rows.shift(); }, opts);',
    'function f(edit, s) { return edit(s, d => { d.x = 2; }); }',
    'function f(undefined, s) { return edit(s, d => { d.x = undefined; }); }',
    'export const f = s => edit(s, d => { d.x = next(); });',
    'export const f = s => edit(s, d => { d.x += next(); });',
    'export const f = s => edit(s, d => { d.x += "1"; });',
    'export const f = s => edit(s, d => { d.x += 2; });',
    'export const f = s => edit(s, async d => { d.x = 2; });',
    'export const f = s => edit(s, d => { d.x = 2; d.y = external(); });',
    'export const f = s => edit(s, d => d.x = 2);',
    'export const f = s => edit(s, d => d.x++);',
    'export const f = s => edit(s, d => { d.y = ++d.x; });',
    'export const f = s => edit(s, d => { d[d.key]++; });',
    'export const f = s => edit(s, d => { d.x--; });',
    'export const f = s => edit(s, d => { d.x++; d.x++; });',
  ])
    assert.equal(
      plugin.transform.call({ parse: parseAst }, 'import { produce as edit } from "@comfortoflogic/scow"; ' + body, 'test.mjs'),
      null,
    );
});

test('compiled increments copy only the edited occurrence and preserve rounded no-ops', () => {
  const plan = preparePlan({ yes: { op: 'increment', path: ['row', 'count'] } });
  const unexpected = () => assert.fail('numeric increment invoked its fallback');
  for (const count of [-2, -0, 0.5, Number.MAX_VALUE]) {
    const row = { count };
    const before = snapshot({ row, other: row });
    const after = executeCompiled(before, unexpected, plan);
    assert.ok(Object.is(before.row.count, count));
    assert.equal(after.row.count, count + 1);
    assert.equal(after === before, Object.is(count, count + 1));
    assert.equal(after.other, before.row);
    assert.ok(isSnapshot(after) && !Object.isFrozen(after.row));
    const frozenBefore = snapshot({ row, other: row }, { autoFreeze: true });
    const frozenAfter = executeCompiled(frozenBefore, unexpected, plan, { autoFreeze: true });
    assert.ok(isSnapshot(frozenAfter) && Object.isFrozen(frozenAfter.row));
  }
  for (const yes of [
    { op: 'increment', path: [] },
    { op: 'increment', path: ['x'], value: undefined },
    { op: 'batch', writes: [{ op: 'increment', path: ['x'] }] },
  ])
    assert.throws(() => preparePlan({ yes }), { code: 'TYPE' });
});

test('increment guard failures preserve recipe conversions and errors with one invocation', () => {
  const recipe = (d) => {
    d.row.count++;
  };
  const plan = preparePlan({ yes: { op: 'increment', path: ['row', 'count'] } });
  for (const input of [
    { row: { count: '41' } },
    { row: { count: true } },
    { row: { count: null } },
    { row: { count: 'invalid' } },
    { row: {} },
    { row: null },
  ]) {
    const base = snapshot(input);
    let calls = 0;
    const run = () =>
      executeCompiled(
        base,
        (d) => {
          calls++;
          recipe(d);
        },
        plan,
      );
    let expected, error;
    try {
      expected = produce(base, recipe);
    } catch (e) {
      error = e;
    }
    if (error) assert.throws(run, { name: error.name, message: error.message });
    else assert.deepEqual(run(), expected);
    assert.equal(calls, 1);
    assert.deepEqual({ ...base, row: base.row && { ...base.row } }, input);
  }
});

test('compiled code shares the package default store and falls back once on a shape mismatch', () => {
  const plan = preparePlan({ yes: { op: 'set', path: ['row', 'x'], value: 2 } });
  const a = snapshot({ row: { x: 1 }, keep: { x: 3 } });
  const b = executeCompiled(a, () => assert.fail('specialized recipe invoked'), plan);
  assert.ok(isSnapshot(b));
  assert.equal(b.keep, a.keep);
  assert.equal(b.row.x, 2);
  assert.equal(
    executeCompiled(b, () => assert.fail(), plan),
    b,
  );
  assert.throws(() => executeCompiled(createCow().snapshot({}), () => {}, plan), { code: 'OWNERSHIP' });
  assert.throws(() => executeCompiled(a, () => {}, { yes: { op: 'set' } }), { code: 'TYPE' });
  assert.throws(() => preparePlan({ yes: { op: 'set', path: ['constructor'], value: 1 } }), { code: 'KEY' });
  let calls = 0;
  const missing = snapshot({});
  assert.equal(
    executeCompiled(
      missing,
      () => {
        calls++;
      },
      plan,
    ),
    missing,
  );
  assert.equal(calls, 1);
  assert.equal(
    produce(a, (d) => {
      d.row.x = 2;
    }).row.x,
    b.row.x,
  );
});

test('compiled scalar writes share one ancestor copy, preserve aliases and collapse reversions', () => {
  const write = (path, value) => ({ op: 'set', path, value });
  const plan = preparePlan({
    yes: { op: 'batch', writes: [write(['user', 'name'], 'after'), write(['user', 'city'], 'Paris'), write(['version'], 2)] },
  });
  const person = { name: 'before', city: 'Rome' };
  const old = snapshot({ user: person, other: person, version: 1 });
  const updated = executeCompiled(old, () => assert.fail('unexpected fallback'), plan);
  assert.equal(updated.user.city, 'Paris');
  assert.equal(updated.other, old.other);
  assert.equal(updated.version, 2);
  assert.equal(
    executeCompiled(updated, () => assert.fail(), plan),
    updated,
  );
  const revert = preparePlan({ yes: { op: 'batch', writes: [write(['version'], 7), write(['version'], 1)] } });
  assert.equal(
    executeCompiled(old, () => assert.fail(), revert),
    old,
  );
  assert.ok(
    scowCompiler().transform.call(
      { parse: parseAst },
      'import {produce} from "@comfortoflogic/scow"; export const edit=s=>produce(s,d=>{d.x=2;d.y=3;});',
      'test.mjs',
    ),
  );
});

test('compiled conditions distinguish a present undefined value from a missing field or array property', () => {
  const branch = (value) => ({ op: 'set', path: ['selected'], value });
  for (const [container, key, fallbacks] of [
    [{ enabled: undefined }, 'enabled', 0],
    [{}, 'enabled', 1],
    [[undefined], '0', 0],
    [[1], '0', 0],
    [[1], '1', 1],
    [[1], 'length', 1],
    [[1], 'map', 1],
  ]) {
    const base = snapshot({ container, selected: null });
    const plan = preparePlan({ test: ['container', key], yes: branch(true), no: branch(false) });
    const recipe = (draft) => {
      draft.selected = Boolean(draft.container[key]);
    };
    let calls = 0;
    const result = executeCompiled(
      base,
      (draft) => {
        calls++;
        recipe(draft);
      },
      plan,
    );
    assert.deepEqual(result, produce(base, recipe));
    assert.equal(calls, fallbacks);
    assert.equal(result.container, base.container);
    assert.equal(base.selected, null);
  }
});

test('compiled single-field writes preserve own keys, arrays and newly added siblings', () => {
  const write = (base, key, value, options) =>
    executeCompiled(base, () => assert.fail('unexpected fallback'), preparePlan({ yes: { op: 'set', path: [key], value } }), options);
  for (const key of ['', '0', 'toString']) {
    const base = snapshot({ [key]: undefined }, { autoFreeze: true });
    const updated = write(base, key, -0, { autoFreeze: true });
    assert.ok(isSnapshot(updated));
    assert.equal(Object.getPrototypeOf(updated), null);
    assert.deepEqual(Reflect.ownKeys(updated), [key]);
    assert.deepEqual(Object.getOwnPropertyDescriptor(updated, key), {
      value: -0,
      writable: false,
      enumerable: true,
      configurable: false,
    });
    assert.equal(write(updated, key, -0, { autoFreeze: true }), updated);
    assert.equal(base[key], undefined);
  }
  const base = snapshot({ keep: { id: 1 } });
  const added = write(base, 'extra', 2);
  assert.deepEqual(Object.keys(added), ['keep', 'extra']);
  assert.equal(added.keep, base.keep);
  const array = snapshot([1], { autoFreeze: true });
  const next = write(array, '0', 2, { autoFreeze: true });
  assert.ok(Array.isArray(next) && Object.isFrozen(next));
  assert.deepEqual(next, [2]);
  assert.deepEqual(array, [1]);
});

test('compiled nested replacements publish owned one-field records at both levels', () => {
  const base = snapshot({ toString: { 0: undefined } }, { autoFreeze: true });
  const plan = preparePlan({ yes: { op: 'set', path: ['toString', '0'], value: -0 } });
  const fallback = () => assert.fail('unexpected fallback');
  const next = executeCompiled(base, fallback, plan, { autoFreeze: true });
  for (const [record, key] of [
    [next, 'toString'],
    [next.toString, '0'],
  ]) {
    assert.ok(isSnapshot(record) && Object.isFrozen(record));
    assert.equal(Object.getPrototypeOf(record), null);
    assert.deepEqual(Reflect.ownKeys(record), [key]);
  }
  assert.ok(Object.is(next.toString['0'], -0));
  assert.equal(base.toString['0'], undefined);
  assert.equal(executeCompiled(next, fallback, plan, { autoFreeze: true }), next);
});

test('compiled shift reuses each surviving occurrence, preserves an empty root, and computes the new height', () => {
  const root = preparePlan({ yes: { op: 'shift', path: [] } });
  const nested = preparePlan({ yes: { op: 'shift', path: ['left'] } });
  const noFallback = () => assert.fail('an owned array should execute the shift plan');
  const empty = snapshot([]);
  assert.equal(executeCompiled(empty, noFallback, root), empty);
  const row = { n: 1 };
  const shared = [row, row, -0, undefined];
  const base = snapshot({ left: shared, right: shared }, { autoFreeze: true });
  const after = executeCompiled(base, noFallback, nested, { autoFreeze: true });
  assert.equal(after.right, base.left);
  assert.equal(after.left[0], base.left[1]);
  assert.ok(isSnapshot(after.left) && Object.isFrozen(after.left));
  assert.deepEqual(after.left, [base.left[1], -0, undefined]);
  assert.equal(base.left.length, 4);

  // Wrap to the default depth limit. The wrapper's admission reads the
  // published child's height, including when only the last survivor is deep.
  for (const [rows, expectedDepth] of [
    [[[[0]], 1], 1],
    [[[[0]], 1, [[2]]], 3],
    [[[[0]]], 1],
  ]) {
    let shifted = executeCompiled(snapshot(rows), noFallback, root);
    for (let depth = expectedDepth; depth < 128; depth++) shifted = snapshot([shifted]);
    assert.throws(() => snapshot([shifted]), { code: 'LIMIT' });
  }
});

test('compiled shift runs the original recipe once on a receiver mismatch and rejects malformed plans', () => {
  const yes = { op: 'shift', path: ['rows'] };
  const plan = preparePlan({ yes });
  for (const input of [{}, { rows: null }, { rows: 1 }, { rows: { shift: false } }]) {
    const base = snapshot(input);
    let calls = 0;
    const recipe = (d) => {
      d.rows.shift();
    };
    assert.throws(() => produce(base, recipe), TypeError);
    assert.throws(
      () =>
        executeCompiled(
          base,
          (d) => {
            calls++;
            recipe(d);
          },
          plan,
        ),
      TypeError,
    );
    assert.equal(calls, 1);
  }
  for (const invalid of [{ yes: { ...yes, value: undefined } }, { test: ['ok'], yes }, { yes: { op: 'batch', writes: [yes] } }])
    assert.throws(() => preparePlan(invalid), { code: 'TYPE' });
  assert.throws(() => executeCompiled(createCow().snapshot({ rows: [] }), () => {}, plan), { code: 'OWNERSHIP' });
});

test('compiled shift subtracts one occurrence from the stored node and string totals', () => {
  const plan = preparePlan({ yes: { op: 'shift', path: [] } });
  const shift = (rows) => executeCompiled(snapshot(rows), () => assert.fail('unexpected fallback'), plan);
  const chunk = snapshot(Array(999).fill(null));
  const remaining = shift([chunk, chunk]);
  // The result has 1,001 logical nodes. Sharing 999 occurrences under
  // another root lands exactly on the default million-node limit.
  const copies = Array(999).fill(remaining);
  assert.equal(snapshot(copies)[998], remaining);
  assert.throws(() => snapshot([...copies, null]), { code: 'LIMIT' });
  const text = 'x'.repeat(1_000_000);
  const strings = Array(8).fill(shift(['y', text, text]));
  assert.equal(snapshot(strings)[7], strings[0]);
  assert.throws(() => snapshot([...strings, 'z']), { code: 'LIMIT' });
});
