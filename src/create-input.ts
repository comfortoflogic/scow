import { Budget, type Store } from './data.js';
import { Session } from './session.js';
import { runRecipe } from './recipe.js';
import type { CreateInput, Draft, OperationOptions } from './types.js';

/** Only the first recipe can identify an imported Set member by the caller's
 * raw object. Later versions use their detached immutable member identities. */
export function createInput<T extends object>(
  store: Store,
  input: CreateInput<T>,
  recipe: (draft: Draft<T>) => void | undefined,
  options?: OperationOptions,
) {
  const admission = new Budget(store.limits, options?.signal, undefined, options?.autoFreeze);
  const aliases = store.has(input) ? undefined : new Map<object, object | null>();
  const base = store.importRoot(input, admission, true, aliases);
  return Session.run(
    store,
    admission.nextPhase(),
    base,
    (s) => {
      s.inputAliases = aliases;
      return runRecipe<T>(s, recipe);
    },
    true,
  );
}
