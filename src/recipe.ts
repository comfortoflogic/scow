import { CowError, type Draft, type Snapshot } from './types.js';
import type { Session } from './session.js';

const asyncPrototype = Object.getPrototypeOf(async function () {});
export function runRecipe<T extends object>(
  session: Session,
  recipe: (draft: Draft<T>) => void | undefined,
  withPatches = false,
): Snapshot<T> {
  if (typeof recipe !== 'function' || Object.getPrototypeOf(recipe) === asyncPrototype)
    throw new CowError('RECIPE', 'Recipe must be a synchronous function');
  session.budget.check();
  const result: unknown = recipe(session.draft as Draft<T>);
  if (result !== undefined) throw new CowError('RECIPE', 'Recipe must be synchronous and return undefined');
  return session.finish(withPatches) as Snapshot<T>;
}
