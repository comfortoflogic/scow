import { createCow, snapshot } from '../src/index.js';
const nativeSetState = createCow().create({ users: new Set([{ id: 1 }]) }, (draft) => {
  draft.users.add({ id: 2 });
  for (const user of draft.users) user.id++;
});
for (const user of nativeSetState.users) {
  // @ts-expect-error Published Set members are readonly.
  user.id++;
}
// @ts-expect-error Published Sets have no mutator.
nativeSetState.users.clear();
// @ts-expect-error Strict snapshot input excludes nested Sets.
snapshot({ users: new Set([1]) });
const rootSet = createCow().create(new Set([1]), (d) => {
  d.add(2);
});
createCow().create(rootSet, (d) => {
  d.add(3);
});
