import { createCow } from '../src/index.js';
const engine = createCow();
const typedKey = engine.snapshot({ code: 'a' });
engine
  .createImmutableSet()
  .add(typedKey)
  .updateMember(typedKey, (draft) => {
    draft.code = 'b';
    // @ts-expect-error a member recipe preserves its model
    draft.code = 2;
  });
// @ts-expect-error object membership requires an owned snapshot
engine.createImmutableSet().updateMember({ code: 'b' }, () => {});
const typedMap = engine.createImmutableMap().set(typedKey, { count: 1 });
typedMap.withMutations((d) => {
  d.set('b', 2);
  d.delete(typedKey);
});
// @ts-expect-error a mutable external object is not a map key
typedMap.has({ code: 'a' });
// @ts-expect-error raw object members require prior admission
engine.createImmutableSet().add({ code: 'a' });
// @ts-expect-error iterating a map yields readonly pairs
for (const pair of typedMap) pair[0] = 2;
const vector = engine.createPersistentVector([1, { code: 'a' }]);
// @ts-expect-error flattened vectors are immutable
vector.toArray()[0] = 4;
