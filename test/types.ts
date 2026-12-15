import {
  diff,
  reconcile,
  snapshot,
  replaceRoot,
  produce,
  produceWithPatches,
  applyPatches,
  createCow,
  createPagedSequence,
} from '../src/index.js';
import type { Patch, Snapshot, StandardSchemaV1, Value } from '../src/index.js';
interface Model {
  items: { id: string; done: boolean }[];
  count: number;
  optional?: string;
}
const raw: Model = { items: [{ id: 'a', done: false }], count: 0 };
const state = snapshot(raw);
const next: Snapshot<Model> = produce(state, (draft) => {
  draft.items[0]!.done = true;
  draft.count++;
  draft.optional = 'hello';
  // @ts-expect-error invalid assignment
  draft.count = 'wrong';
});
// @ts-expect-error snapshot is readonly
next.count++;
// @ts-expect-error nested readonly
next.items[0]!.done = false;
// @ts-expect-error cannot pass raw input to produce
produce(raw, () => {});
const patches: readonly Patch[] = produceWithPatches(next, (d) => {
  d.count++;
}).patches;
applyPatches(next, patches);
createCow().create(raw, (d) => {
  d.count++;
});
// @ts-expect-error async recipes cannot be admitted
produce(next, async (d) => {
  d.count++;
});
// @ts-expect-error returning a replacement is unsupported
produce(next, (d) => ({ count: d.count }));

const paged = createPagedSequence([1, { n: 2 }]);
paged.applyPatches(paged.spliceWithPatches(0, 1, [3]).patches);
// @ts-expect-error flat sequence output is readonly
paged.toArray()[0] = 4;
// @ts-expect-error sequence elements must be supported data
paged.set(0, new Date());

const replaced: Snapshot<Model> = replaceRoot(state, { items: [], count: 0 }).state;
replaceRoot(state, replaced);
interface Account {
  user: string | null;
  cart: string[];
}
const account = snapshot<Account>({ user: 'Ada', cart: ['book'] });
replaceRoot(account, { user: null, cart: [] });
// @ts-expect-error a replacement must satisfy the base model
replaceRoot(account, { user: 7, cart: [] });
// @ts-expect-error a raw base has no ownership brand
replaceRoot(raw, raw);
const either = snapshot<Account | number[]>({ user: null, cart: [] });
replaceRoot(either, [1]);
const broad = snapshot<object>({});
// @ts-expect-error roots must be containers even when the base model is broad
replaceRoot(broad, 'scalar');

// An owned child keeps its object identity when admitted as a typed base.
// Model inference must still expose the row fields in a separate recipe.
const itemBase = snapshot(state.items[0]!);
const itemResult = produce(itemBase, (draft) => {
  draft.done = true;
});
const done: boolean = itemResult.done;
void done;

// CORE-09 checks are compile-only. These calls intentionally contain invalid
// data so that each @ts-expect-error fails the suite if a guard disappears.
interface Branch {
  name: string;
  children?: readonly Branch[];
}
declare const branch: Branch;
const tree = snapshot(branch);
produce(tree, (d) => {
  d.children?.push({ name: 'leaf' });
});
const pair = snapshot([1, 'a'] as const);
const tupleItem: 'a' = pair[1];
void tupleItem;
snapshot(next);
snapshot(pair);
snapshot({ nestedSnapshot: next, dynamic: {} as unknown });
snapshot({ dictionary: {} as Record<string, Model> });
declare const mixed: { n: number } | Date;
// @ts-expect-error either branch may reach admission
snapshot(mixed);
// @ts-expect-error a function cannot be a root
snapshot(() => 1);
// @ts-expect-error date instances cannot be roots
snapshot(new Date());
// @ts-expect-error nested unsupported leaves in readonly arrays
snapshot({ items: [{ when: 1n }] as const });
// @ts-expect-error unsupported member of a scalar union
snapshot({ value: '' as string | symbol });
// @ts-expect-error reserved own data key
snapshot({ item: { constructor: 0 } });
// @ts-expect-error known symbol key
snapshot({ [Symbol.iterator]: 0 });
// @ts-expect-error extra property on an array
snapshot(Object.assign([1], { label: 'extra' }));
// @ts-expect-error a negative key names an extra property on an array
snapshot(Object.assign([1], { '-1': 0 }));
// @ts-expect-error custom method on a record
snapshot({ action() {} });
// @ts-expect-error unsupported Map values fail the create input projection
createCow().create({ values: new Map<string, Date>() }, () => {});
// @ts-expect-error a replacement must be publishable even with a broad base model
replaceRoot(broad, new Uint8Array(8));
// @ts-expect-error bad replacement field even through a base with a dynamic field
replaceRoot(snapshot({ input: {} as unknown }), { input: new Set() });
replaceRoot<Model>(next, replaced);
// @ts-expect-error a fresh replacement literal must use the model's field names
replaceRoot(account, { user: null, cart: [], typo: true });
const extendedAccount = { user: null, cart: [], extra: 'supported data' };
replaceRoot(account, extendedAccount);
declare const dataRows: readonly Value[];
snapshot(dataRows);
declare const uncertainRows: { row: Value | Date };
// @ts-expect-error adding Date to the recursive Value type makes it unsafe
snapshot(uncertainRows);
declare const recursiveInvalid: { next?: typeof recursiveInvalid; value: bigint };
// @ts-expect-error a recursive model can still have detectable invalid fields
snapshot(recursiveInvalid);
declare const maybeDate: { next?: { when: Date } };
// @ts-expect-error optional nesting cannot hide an unsupported field type
snapshot(maybeDate);
const created = createCow().create(raw, (draft) => {
  draft.items.push({ id: 'b', done: true });
});
const createdCount: number = created.count;
void createdCount;

// A vendor may declare async results even for schemas that run synchronously.
// The runtime checks the actual result. The base still determines the return type.
declare const modelSchema: StandardSchemaV1<unknown, Model>;
const validated: Snapshot<Model> = applyPatches(next, patches, { schema: modelSchema });
applyPatches(validated, [], { schema: undefined });
// @ts-expect-error a bare predicate does not implement Standard Schema v1
applyPatches(validated, [], { schema: () => true });

// Configured page operations use the same public types as the default engine.
const bounded = createCow({ maxAllocationSlots: 1024, autoFreeze: true });
const first: Value = bounded.createPagedSequence([1]).get(0);
void first;
snapshot(raw, { autoFreeze: true });
produce(
  next,
  (d) => {
    d.count++;
  },
  { autoFreeze: false },
);
// @ts-expect-error allocation allowances must be numeric
createCow({ maxAllocationSlots: '1024' });
// @ts-expect-error autoFreeze must be boolean
createCow({ autoFreeze: 'yes' });
// @ts-expect-error per-call autoFreeze must be boolean
snapshot(raw, { autoFreeze: 1 });

// Standard host signals and structural signals work with the same declarations.
const cancellable: import('../src/index.js').OperationOptions = { signal: new AbortController().signal };
const signalledState: Snapshot<Model> = produce(
  next,
  (draft) => {
    draft.count++;
  },
  cancellable,
);
applyPatches(signalledState, [], { ...cancellable, schema: modelSchema });
bounded.createPagedSequence([1], cancellable).set(0, 2, { signal: { aborted: false } });
// @ts-expect-error a signal must expose a boolean cancellation state
snapshot(raw, { signal: { aborted: 0 } });

const sharedModel: Snapshot<Model> = reconcile(state, raw);
const valueDelta: readonly Patch[] = diff(state, sharedModel);
void valueDelta;
// @ts-expect-error the old root must belong to an engine
reconcile(raw, raw);
// @ts-expect-error unsupported incoming data is rejected at compile time too
reconcile(state, { row: new Date() });
// @ts-expect-error diff requires two owned snapshots
diff(state, raw);

const keyedModel: Snapshot<Model> = reconcile(state, raw, { arrayKeys: [{ path: ['items'], field: 'id' }], schema: modelSchema });
void keyedModel;
