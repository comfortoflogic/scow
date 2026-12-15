// Test harness only: Node supplies a bare VM context and ES module loader.
// This does not claim that node:vm is an adversarial security sandbox.
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolve, dirname } from 'node:path';
import assert from 'node:assert/strict';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../dist');
const context = vm.createContext(Object.create(null));
const modules = new Map();
function load(path) {
  if (!path.startsWith(root + '/')) throw new Error('External import: ' + path);
  if (!modules.has(path)) {
    modules.set(
      path,
      readFile(path, 'utf8').then((code) => new vm.SourceTextModule(code, { context, identifier: pathToFileURL(path).href })),
    );
  }
  return modules.get(path);
}
const smoke = new vm.SourceTextModule(
  `
  import { snapshot, produceWithPatches, applyPatches, diff, reconcile, createImmutableMap, createImmutableSet, createPersistentVector } from './index.mjs';
  import * as standard from './index.mjs';
  import * as v8 from './v8/index.mjs';
  import * as immerStd from './immer.mjs';
  import * as immerV8 from './v8/immer.mjs';
  if (typeof process !== 'undefined' || typeof require !== 'undefined' || typeof Buffer !== 'undefined') throw new Error('Host globals exposed');
  // Count prototype changes only inside this isolated test realm. This
  // detects a build that emits the same constructor into both package targets.
  const setPrototype = Object.setPrototypeOf;
  let clears = 0, insertions = 0;
  Object.setPrototypeOf = (record, proto) => {
    if (proto === null && Reflect.ownKeys(record).length === 0) clears++;
    if (proto === null && Object.hasOwn(record, 'added')) insertions++;
    return setPrototype(record, proto);
  };
  try {
    for (const [api, expected] of [[standard, 0], [v8, 2]]) {
      for (const owner of [api, api.createCow({ autoFreeze: true })]) {
        const freezeOpts = owner === api ? { autoFreeze: true } : undefined;
        clears = 0;
        const row = owner.snapshot({ child: { value: 1 } }, freezeOpts);
        if (clears !== expected || !Object.isFrozen(row.child) || Object.getPrototypeOf(row.child) !== null)
          throw Error('Incorrect packaged record constructor');
        // The build condition controls the copy. A signal always takes the ordinary
        // path, even on V8. Both paths publish frozen data when autoFreeze is true and can undo the insertion.
        const base = owner.snapshot({ first: 1, keep: { id: 2 }, third: 3, fourth: 4 }, freezeOpts);
        for (const options of [freezeOpts, { ...freezeOpts, signal: { aborted: false } }]) {
          insertions = 0;
          const change = owner.produceWithPatches(base, d => { d.added = d.keep; }, options);
          if (insertions !== Number(api === v8 && !options?.signal) ||
              change.state.added !== base.keep || Object.getPrototypeOf(change.state) !== null ||
              !Object.isFrozen(change.state) || Object.hasOwn(base, 'added'))
            throw Error('Incorrect packaged field insertion');
          const restored = owner.applyPatches(change.state, change.inversePatches, freezeOpts);
          if (Object.keys(restored).join() !== Object.keys(base).join() || restored.keep !== base.keep)
            throw Error('Incorrect insertion undo');
        }
      }
    }
  } finally { Object.setPrototypeOf = setPrototype; }
  const initial = snapshot({ a: [{ n: 1 }], keep: { x: 2 } });
  // Structural signals work in a bare realm without host cancellation globals.
  let cancelled = false;
  try { snapshot(initial, { signal: { aborted: true } }); }
  catch (error) { cancelled = error.code === 'CANCELLED'; }
  if (!cancelled) throw new Error('Portable cancellation failed');
  const c = produceWithPatches(initial, d => { d.a[0].n++; });
  const replica = applyPatches(initial, c.patches);
  if (initial.a[0].n !== 1 || replica.a[0].n !== 2 || replica.keep !== initial.keep) throw new Error('Incorrect portable runtime');
  const refreshed = reconcile(initial, { keep: { x: 2 }, a: [{ n: 1 }] });
  if (refreshed.keep !== initial.keep || !diff(initial, refreshed).length) throw new Error('Incorrect portable reconciliation');
  const map = createImmutableMap().set(initial, 1);
  const set = createImmutableSet().add(initial);
  const vector = createPersistentVector([1, 2, 3]).splice(1, 1, [4]);
  if (map.get(initial) !== 1 || !set.has(initial) || vector.get(1) !== 4) throw new Error('Incorrect portable collection');
  for (const [core, compat] of [[standard, immerStd], [v8, immerV8]]) {
    const [next, patches, inv] = compat.produceWithPatches({ count: 1, keep: { a: 1 } }, d => { d.count++; });
    if (!core.isSnapshot(next) || !Object.isFrozen(next) || next.count !== 2) throw new Error('Incorrect portable Immer compat');
    if (compat.applyPatches({ count: 1, keep: { a: 1 } }, patches).count !== 2) throw new Error('Incorrect portable Immer replay');
    if (compat.applyPatches(next, inv).count !== 1) throw new Error('Incorrect portable Immer undo');
  }
  export const passed = true;
`,
  { context, identifier: pathToFileURL(resolve(root, 'smoke.js')).href },
);
await smoke.link(async (specifier, from) => {
  if (!specifier.startsWith('./')) throw new Error('Non-relative runtime dependency: ' + specifier);
  return load(fileURLToPath(new URL(specifier, from.identifier)));
});
await smoke.evaluate();
assert.equal(smoke.namespace.passed, true);
console.log('Portable ESM smoke test passed: no process, require, Buffer or external runtime imports.');
