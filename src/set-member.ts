import { editTrie } from './champ.js';
import { end, type CollectionState, type CollectionStore, type Entry } from './collection-store.js';
import type { Budget } from './budget.js';
import { runRecipe } from './recipe.js';
import { Session } from './session.js';
import { CowError, type Draft, type Snapshot } from './types.js';

/** Re-key the exact membership occurrence whose object was edited. The member
 * session can only return its base or a fresh frozen root. Consequently the
 * new key cannot collide by identity with another member in the input Set. */
export function updateMember<T extends object>(
  ctx: CollectionStore,
  base: CollectionState,
  member: Snapshot<T>,
  recipe: (draft: Draft<T>) => void | undefined,
  budget: Budget,
): CollectionState {
  const old = ctx.get(base, member, budget);
  if (!old) return base;
  const next = Session.run(ctx.data, budget, member, (session) => runRecipe<T>(session, recipe));
  if (next === member) return base;
  return rekeyMember(ctx, base, member, next, old, budget);
}

/** Both callers resolve a fresh frozen member before changing its membership key.
 * When called with a shared transient owner, mutates state in place so batch
 * edits share copied trie paths across multiple member updates. */
export function rekeyMemberInPlace(
  ctx: CollectionStore,
  state: CollectionState,
  member: Snapshot<object>,
  next: Snapshot<object>,
  old: Entry,
  owner: object,
  budget: Budget,
  checkTotals = true,
): void {
  const before = ctx.data.info(member, budget),
    after = ctx.data.info(next, budget);
  const nodes = state.nodes - before.nodes + after.nodes,
    units = state.units - before.units + after.units;
  const { limits } = budget;
  if ((checkTotals && (nodes > limits.maxNodes || units > limits.maxStringUnits)) || after.depth + 1 > limits.maxDepth)
    throw new CowError('LIMIT', 'Collection size/depth limit exceeded');
  state.nodes = nodes;
  state.units = units;
  if (old.prev === end) state.first = next;
  else {
    const prev = ctx.getOwned(state, old.prev, budget)!;
    budget.allocation?.reserve(4);
    state.root = editTrie(state.root, ctx.hash(old.prev, budget), old.prev, { ...prev, next }, owner, budget);
  }
  if (old.next === end) state.last = next;
  else {
    const following = ctx.getOwned(state, old.next, budget)!;
    budget.allocation?.reserve(4);
    state.root = editTrie(state.root, ctx.hash(old.next, budget), old.next, { ...following, prev: next }, owner, budget);
  }
  state.root = editTrie(state.root, ctx.hash(member, budget), member, undefined, owner, budget);
  state.root = editTrie(state.root, ctx.hash(next, budget), next, old, owner, budget);
}

export function rekeyMember(
  ctx: CollectionStore,
  base: CollectionState,
  member: Snapshot<object>,
  next: Snapshot<object>,
  old: Entry,
  budget: Budget,
): CollectionState {
  // A fresh ownership token prevents any partial relink from reaching the input.
  budget.allocation?.reserve(8);
  const owner = {},
    state = { ...base };
  rekeyMemberInPlace(ctx, state, member, next, old, owner, budget, true);
  return state;
}
