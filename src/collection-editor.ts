import { CowError } from './types.js';
import type { CollectionKey } from './collection-store.js';

export type Write = (key: CollectionKey, value: unknown, remove: boolean) => void;
// A retained editor keeps only the closed gate. Drop its reference to the
// transaction function so revoked editors cannot retain an entire old trie.
export function editorGate(action: Write) {
  let live: Write | undefined = action;
  return {
    write(key: CollectionKey, value: unknown, remove: boolean) {
      if (!live) throw new CowError('DRAFT', 'Closed collection editor');
      live(key, value, remove);
    },
    close() {
      live = undefined;
    },
  };
}
const asyncPrototype = Object.getPrototypeOf(async function () {});
export function checkRecipe(recipe: unknown): void {
  if (typeof recipe !== 'function' || Object.getPrototypeOf(recipe) === asyncPrototype) {
    throw new CowError('RECIPE', 'Expected a synchronous collection recipe');
  }
}
