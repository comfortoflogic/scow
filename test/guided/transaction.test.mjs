import { test } from 'vite-plus/test';
import assert from 'node:assert/strict';
import { snapshot, produceWithPatches, applyPatches } from '../../src/index.ts';
import { plain, run } from '../reference-edits.mjs';

// Each triple is one existing model edit. Opcode 20 commits the pending
// transaction and starts another against the published result.
test('guided record and array edits agree with the model and round-trip', () => {
  const program = JSON.parse(process.env.SCOW_TRACE ?? '[]');
  let state = snapshot({
    items: [
      { n: 1, nested: { flag: false } },
      { n: 2, nested: { flag: true } },
    ],
    props: {},
    untouched: { value: 42 },
  });
  const stable = state.untouched;
  const model = plain(state);
  let edits = [];
  function commit() {
    const before = plain(state);
    for (const edit of edits) run(model, edit);
    const change = produceWithPatches(state, (draft) => {
      for (const edit of edits) run(draft, edit);
    });
    assert.deepEqual(plain(change.state), model);
    assert.deepEqual(plain(state), before);
    assert.equal(change.state.untouched, stable);
    const replay = applyPatches(state, change.patches);
    assert.deepEqual(replay, change.state);
    assert.deepEqual(Object.keys(replay.props), Object.keys(change.state.props));
    const restored = applyPatches(replay, change.inversePatches);
    assert.deepEqual(restored, state);
    assert.deepEqual(Object.keys(restored.props), Object.keys(state.props));
    state = change.state;
    edits = [];
  }
  for (const edit of program) {
    assert.ok(Array.isArray(edit) && edit.length === 3 && edit.every((n) => Number.isSafeInteger(n) && n >= 0) && edit[0] <= 20);
    if (edit[0] === 20) commit();
    else edits.push(edit);
  }
  commit();
});
