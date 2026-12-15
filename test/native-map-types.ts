import { createCow, snapshot } from '../src/index.js';
const mapState = createCow().create(new Map([[{ id: 1 }, { score: 1 }]]), (draft) => {
  for (const [k, v] of draft) {
    // @ts-expect-error Object keys stay frozen inside the recipe.
    k.id++;
    v.score++;
  }
});
for (const value of mapState.values()) {
  // @ts-expect-error Published Map values are immutable.
  value.score++;
}
// @ts-expect-error snapshot accepts only plain data.
snapshot({ entries: new Map([[1, 2]]) });
