import { Budget, checkSignal, resolveAutoFreeze } from './budget.js';
import { CowError } from './types.js';
import type { ApplyOptions, Change, CheckedInput, Limits, OperationOptions, Patch, Snapshot, Value } from './types.js';

/** Experimental layout. Patch paths address these pages and offsets directly. */
const width = 128;
// Recursive Value is already deeply readonly. Use unknown for engine generics
// so TypeScript need not recursively remap its index signature. Admission
// checks every external leaf before the public methods expose it as Value.
type Pages = Snapshot<unknown[][]>;
type Edit = (draft: unknown[][]) => void;
interface PageEngine {
  readonly limits: Readonly<Limits>;
  snapshot<T extends object>(budget: Budget, input: CheckedInput<T>): Snapshot<T>;
  produce(budget: Budget, base: Pages, edit: Edit): Pages;
  change(budget: Budget, base: Pages, edit: Edit): Change<unknown[][]>;
  replay(budget: Budget, base: Pages, batch: unknown, options: ApplyOptions | undefined, checkLayout: (state: Pages) => void): Pages;
}

export interface PagedChange {
  readonly state: PagedSequence;
  readonly patches: readonly Patch[];
  readonly inversePatches: readonly Patch[];
}

export interface PagedSequence {
  readonly length: number;
  /** Reads and writes require an existing index. All edits return immutable versions. */
  get(index: number, options?: OperationOptions): Value;
  set(index: number, value: Value, options?: OperationOptions): PagedSequence;
  setWithPatches(index: number, value: Value, options?: OperationOptions): PagedChange;
  /** Replace exactly deleteCount elements. Only insertion may start at length. */
  splice(index: number, deleteCount: number, items: readonly Value[], options?: OperationOptions): PagedSequence;
  spliceWithPatches(index: number, deleteCount: number, items: readonly Value[], options?: OperationOptions): PagedChange;
  /** Authorization receives physical page paths. An invalid final layout aborts publication. */
  applyPatches(batch: unknown, options?: ApplyOptions): PagedSequence;
  toArray(options?: OperationOptions): readonly Value[];
}

function checkRange(value: number, max: number): void {
  if (!Number.isSafeInteger(value) || Object.is(value, -0) || value < 0 || value > max) {
    throw new RangeError('Paged sequence index or count outside range');
  }
}

// Copy and validate before indexing external arrays. Reading an ordinary getter
// or spreading an unvalidated iterable would bypass descriptor-based admission.
function admit(cow: PageEngine, budget: Budget, values: readonly Value[]): readonly Value[] {
  if (!Array.isArray(values)) throw new CowError('TYPE', 'Expected a dense array');
  return cow.snapshot<readonly unknown[]>(budget, values) as readonly Value[];
}

/** Only this module can wrap a page root. Captured pages are deeply frozen. */
export function pageInput(cow: PageEngine, input: readonly Value[], options?: OperationOptions): PagedSequence {
  const budget = new Budget(cow.limits, options?.signal, undefined, options?.autoFreeze);
  const values = admit(cow, budget, input);
  // Outer container, one entry and slice per page, and one entry per element.
  budget.allocation?.reserve(1 + 2 * Math.ceil(values.length / width) + values.length);
  const pages: Value[][] = [];
  for (let i = 0; i < values.length; i += width) pages.push(values.slice(i, i + width));
  return wrap(cow, cow.snapshot<unknown[][]>(budget.nextPhase(), pages), budget);
}

function wrap(cow: PageEngine, pages: Pages, construction: Budget): PagedSequence {
  construction.allocation?.reserve(9); // Sequence record, length and seven methods.
  const length = pages.length ? (pages.length - 1) * width + pages[pages.length - 1]!.length : 0;
  const read = (index: number): Value => pages[Math.floor(index / width)]![index % width] as Value;
  const publish = (budget: Budget, next: Pages): PagedSequence => {
    budget.check();
    return next === pages ? sequence : wrap(cow, next, budget);
  };
  const withPatches = (budget: Budget, edit: Edit): PagedChange => {
    const { state, patches, inversePatches } = cow.change(budget, pages, edit);
    budget.allocation?.reserve(4);
    return Object.freeze({ state: publish(budget, state), patches, inversePatches });
  };
  const set = (index: number, value: Value): Edit => {
    checkRange(index, length - 1);
    return (draft) => {
      draft[Math.floor(index / width)]![index % width] = value;
    };
  };
  const splice = (budget: Budget, index: number, count: number, input: readonly Value[]): Edit => {
    checkRange(index, length);
    checkRange(count, length - index);
    const items = admit(cow, budget.nextPhase(), input);
    const delta = items.length - count;
    const nextLength = length + delta;
    if (nextLength > cow.limits.maxArrayLength) throw new CowError('LIMIT', 'Sequence length exceeded');
    return (draft) => {
      // Equal-width replacements preserve the suffix and can touch two partial pages.
      if (delta === 0) {
        for (let j = 0; j < items.length; j++) {
          const pos = index + j;
          draft[Math.floor(pos / width)]![pos % width] = items[j];
        }
        return;
      }
      // A shifted suffix can reuse an entire old page when both ends align.
      // All reads use the original root, even when the draft overwrites an earlier page.
      const pageCount = Math.ceil(nextLength / width);
      for (let page = Math.floor(index / width); page < pageCount; page++) {
        const start = page * width;
        if (start >= index + items.length && delta % width === 0) {
          // Draft assignment admits this frozen page by identity. No caller writes through the cast.
          draft[page] = pages[(start - delta) / width] as unknown[];
          continue;
        }
        budget.allocation?.reserve(1 + Math.min(width, nextLength - start));
        const values: Value[] = [];
        for (let pos = start; pos < Math.min(start + width, nextLength); pos++) {
          if (pos < index) values.push(read(pos));
          else if (pos < index + items.length) values.push(items[pos - index]);
          else values.push(read(pos - delta));
        }
        draft[page] = values;
      }
      draft.length = pageCount;
    };
  };
  const sequence: PagedSequence = Object.freeze({
    length,
    get(index: number, options?: OperationOptions) {
      checkSignal(options?.signal);
      resolveAutoFreeze(cow.limits, options?.autoFreeze);
      checkRange(index, length - 1);
      return read(index);
    },
    set(index: number, value: Value, options?: OperationOptions) {
      const budget = new Budget(cow.limits, options?.signal, undefined, options?.autoFreeze);
      return publish(budget, cow.produce(budget, pages, set(index, value)));
    },
    setWithPatches(index: number, value: Value, options?: OperationOptions) {
      return withPatches(new Budget(cow.limits, options?.signal, undefined, options?.autoFreeze), set(index, value));
    },
    splice(index: number, count: number, items: readonly Value[], options?: OperationOptions) {
      const budget = new Budget(cow.limits, options?.signal, undefined, options?.autoFreeze);
      return publish(budget, cow.produce(budget, pages, splice(budget, index, count, items)));
    },
    spliceWithPatches(index: number, count: number, items: readonly Value[], options?: OperationOptions) {
      const budget = new Budget(cow.limits, options?.signal, undefined, options?.autoFreeze);
      return withPatches(budget, splice(budget, index, count, items));
    },
    applyPatches(batch: unknown, options?: ApplyOptions) {
      const budget = new Budget(cow.limits, options?.signal, undefined, options?.autoFreeze);
      const next = cow.replay(budget, pages, batch, options, (next) => {
        // A valid engine patch can still break the sequence layout. Check the
        // complete candidate before exposing it, including its logical length.
        if (next !== pages) {
          if (!Array.isArray(next)) throw new CowError('PATCH', 'Invalid sequence root');
          for (let i = 0; i < next.length; i++) {
            // Layout validation is part of this replay, even for an already-owned replacement.
            budget.spend();
            const page = next[i];
            if (!Array.isArray(page) || !page.length || page.length > width || (i < next.length - 1 && page.length !== width)) {
              throw new CowError('PATCH', 'Invalid sequence page shape');
            }
          }
          if (next.length && (next.length - 1) * width + next[next.length - 1]!.length > cow.limits.maxArrayLength) {
            throw new CowError('LIMIT', 'Sequence length exceeded');
          }
        }
      });
      return publish(budget, next);
    },
    // Elements follow snapshot freezing. Freeze the flat outer array only when autoFreeze is enabled.
    toArray(options?: OperationOptions): readonly Value[] {
      // This call creates exactly one flat array. Its complete cost is known
      // up front and there is no later phase that needs a running counter.
      const signal = options?.signal;
      checkSignal(signal);
      const autoFreeze = resolveAutoFreeze(cow.limits, options?.autoFreeze);
      if (length > cow.limits.maxOperations) throw new CowError('LIMIT', 'Operation budget exhausted');
      const limit = cow.limits.maxAllocationSlots;
      if (limit !== undefined && 1 + length > limit) throw new CowError('LIMIT', 'Allocation budget exhausted');
      const flat = (autoFreeze ? Object.freeze(pages.flat()) : pages.flat()) as readonly Value[];
      checkSignal(signal);
      return flat;
    },
  });
  return sequence;
}
