import type { Budget } from './budget.js';
interface OrderedKeys {
  size: number;
  has(key: unknown, budget: Budget): boolean;
  values(budget: Budget): IterableIterator<unknown>;
}

export const noSingleAdded = Symbol();

/** Native iterators stay live across delete, clear and reinsert. Their prefix
 * walks the immutable base; every newly inserted occurrence goes on the tail. */
export class DraftMembers<Base extends OrderedKeys = import('./ordered-members.js').OrderedMembers> {
  added?: Set<unknown>;
  removed?: Set<unknown>;
  singleAdded: unknown = noSingleAdded;
  cleared = false;
  constructor(
    readonly base: Base,
    readonly budget: Budget,
  ) {}
  get addedSize(): number {
    return this.added !== undefined ? this.added.size : this.singleAdded !== noSingleAdded ? 1 : 0;
  }
  get removedSize(): number {
    return this.removed !== undefined ? this.removed.size : 0;
  }
  get size() {
    return (this.cleared ? 0 : this.base.size - this.removedSize) + this.addedSize;
  }
  get originalPrefix() {
    return !this.cleared && this.removedSize === 0;
  }
  hasAdded(v: unknown): boolean {
    if (this.added !== undefined) return this.added.size !== 0 && this.added.has(v);
    return this.singleAdded !== noSingleAdded && v === this.singleAdded;
  }
  hasRemoved(v: unknown): boolean {
    return this.removed !== undefined && this.removed.size !== 0 && this.removed.has(v);
  }
  has(v: unknown) {
    return this.hasAdded(v) || (!this.cleared && !this.hasRemoved(v) && this.base.has(v, this.budget));
  }
  add(v: unknown) {
    if (this.added !== undefined) {
      this.added.add(v);
    } else if (this.singleAdded === noSingleAdded) {
      this.singleAdded = v === 0 ? 0 : v;
    } else if (v !== this.singleAdded) {
      const set = (this.added = new Set());
      set.add(this.singleAdded);
      set.add(v);
      this.singleAdded = noSingleAdded;
    }
  }
  delete(v: unknown) {
    if (this.added !== undefined) {
      if (this.added.delete(v)) return true;
    } else if (this.singleAdded !== noSingleAdded && v === this.singleAdded) {
      this.singleAdded = noSingleAdded;
      return true;
    }
    this.budget.allocation?.reserve(1);
    (this.removed ??= new Set()).add(v);
    return true;
  }
  clear() {
    this.cleared = true;
    this.removed?.clear();
    this.added?.clear();
    this.singleAdded = noSingleAdded;
  }
  promoteAdded(): Set<unknown> | undefined {
    if (this.singleAdded !== noSingleAdded) {
      const set = (this.added = new Set());
      set.add(this.singleAdded);
      this.singleAdded = noSingleAdded;
      return set;
    }
    return this.added;
  }
  *values() {
    if (!this.cleared)
      for (const v of this.base.values(this.budget)) {
        if (this.cleared) break;
        if (!this.hasRemoved(v)) yield v;
      }
    const tail = this.promoteAdded();
    if (tail !== undefined) yield* tail;
  }
  [Symbol.iterator]() {
    return this.values();
  }
}
