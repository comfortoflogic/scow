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
  type Draft,
  type Immutable,
  type Patch,
  type WritableDraft,
} from '@comfortoflogic/scow/immer';

interface State {
  readonly count: number;
  readonly nested: { readonly label: string };
  readonly list: readonly number[];
}

const base: State = { count: 0, nested: { label: 'a' }, list: [1, 2] };

// Direct produce (default and named)
const s1: State = produce(base, (draft) => {
  draft.count += 1;
  draft.nested.label = 'b';
  draft.list.push(3);
  const snap: Draft<State> = current(draft);
  void snap;
});
const s2: State = produceDefault(s1, (draft) => {
  draft.count++;
});
void s2;

// Returning replacement or nothing
const gone: undefined = produce(base, () => nothing);
void gone;

// Curried producer (React setState style)
const inc = produce((draft: WritableDraft<State>) => {
  draft.count++;
});
const s3: State = inc(base);
void s3;

// Curried reducer with default base and action arg (Redux style)
type Action = { type: 'add'; by: number };
const reducer = produce((draft: Draft<State>, action: Action) => {
  draft.count += action.by;
}, base);
const s4: State = reducer(undefined, { type: 'add', by: 5 });
void s4;

// produceWithPatches tuple & applyPatches
const [s5, patches, inversePatches]: readonly [State, readonly Patch[], readonly Patch[]] = produceWithPatches(base, (d) => {
  d.count = 10;
});
const s6: State = applyPatches(base, patches, { authorize: (p) => p.op === 'replace' });
const s7: State = applyPatches(s5, inversePatches);
void s6;
void s7;

// Immer class & helpers
const custom = new Immer({ autoFreeze: false, maxDepth: 16 });
custom.setAutoFreeze(true);
const s8: State = custom.produce(base, (d) => {
  d.count = 3;
});
void s8;

enableMapSet();
enablePatches();
setAutoFreeze(true);
const _d: boolean = isDraft(base);
const _dr: boolean = isDraftable(base);
const _f: State = freeze(base, true);
const _cd: Draft<State> = castDraft(base);
const _ci: Immutable<State> = castImmutable(base);
void [_d, _dr, _f, _cd, _ci];
