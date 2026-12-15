import { assertArrayLength, own, type Budget } from './data.js';
import { CowError } from './types.js';
const setSize = Object.getOwnPropertyDescriptor(Set.prototype, 'size')!.get!;
const mapSize = Object.getOwnPropertyDescriptor(Map.prototype, 'size')!.get!;
/** Only inert, hidden mutator overrides on frozen inputs may be ignored.
 * Intrinsic size getters check the actual native receiver before iteration. */
export function checkCollectionInput(input: object, map: boolean, budget: Budget) {
  const keys = Reflect.ownKeys(input);
  budget.allocation?.reserve(2 + keys.length);
  for (const key of keys) {
    budget.spend();
    const descriptor = Object.getOwnPropertyDescriptor(input, key);
    if (
      !descriptor ||
      descriptor.enumerable ||
      !own(descriptor, 'value') ||
      typeof descriptor.value !== 'function' ||
      (key !== (map ? 'set' : 'add') && key !== 'delete' && key !== 'clear')
    )
      throw new CowError('TYPE', 'Custom collection properties are unsupported');
  }
  let size: number;
  try {
    size = Reflect.apply(map ? mapSize : setSize, input, []);
  } catch {
    throw new CowError('TYPE', 'Expected a native collection');
  }
  assertArrayLength(size, budget.limits);
}
