import type { Budget, Data } from './data.js';

// One bit per position. A vacant page needs only a link in the directory.
const width = 32;
interface Page {
  owner: object;
  slots: Data[];
  free: number;
  next: number;
}

/** Only an owning transaction can change a directory or page. The free-page
 * chain lives in the same version as the rows and allows unrelated branches
 * to reuse a deleted position independently. Occupancy is independent of
 * payload, so undefined, signed zero and object references all keep their meaning. */
export class MapValues {
  private constructor(
    private readonly owner: object,
    private readonly pages: (Page | number)[],
    private firstFree: number,
    public live: number,
  ) {}

  static empty(owner: object, budget: Budget): MapValues {
    budget.allocation?.reserve(6);
    return new MapValues(owner, [], -1, 0);
  }

  editable(owner: object, budget: Budget): MapValues {
    if (owner === this.owner) return this;
    budget.allocation?.reserve(6 + this.pages.length);
    budget.spend(1 + this.pages.length);
    return new MapValues(owner, this.pages.slice(), this.firstFree, this.live);
  }

  /** The key index supplies a live position. A numeric directory entry is
   * an empty page and therefore cannot be reached by an existing key. */
  get(slot: number): Data {
    return (this.pages[Math.floor(slot / width)] as Page).slots[slot % width];
  }

  private writable(index: number, budget: Budget): Page {
    const source = this.pages[index];
    if (source === undefined || typeof source === 'number') {
      budget.allocation?.reserve(source === undefined ? 7 : 6);
      return (this.pages[index] = { owner: this.owner, free: -1, next: source ?? -1, slots: [] });
    }
    if (source.owner === this.owner) return source;
    budget.spend(1 + source.slots.length);
    budget.allocation?.reserve(6 + source.slots.length);
    return (this.pages[index] = { owner: this.owner, free: source.free, next: source.next, slots: source.slots.slice() });
  }

  set(slot: number, value: Data, budget: Budget): void {
    this.writable(Math.floor(slot / width), budget).slots[slot % width] = value;
  }

  insert(value: Data, budget: Budget): number {
    const index = this.firstFree < 0 ? this.pages.length : this.firstFree;
    const page = this.writable(index, budget);
    const bit = page.free & -page.free;
    const offset = 31 - Math.clz32(bit);
    page.free ^= bit;
    this.firstFree = page.free === 0 ? page.next : index;
    if (offset === page.slots.length) budget.allocation?.reserve(1);
    page.slots[offset] = value;
    this.live++;
    return index * width + offset;
  }

  release(slot: number, budget: Budget): void {
    const index = Math.floor(slot / width);
    const page = this.writable(index, budget);
    if (page.free === 0) {
      page.next = this.firstFree;
      this.firstFree = index;
    }
    const offset = slot % width;
    page.slots[offset] = undefined;
    page.free |= 1 << offset;
    if (page.free === -1) this.pages[index] = page.next;
    this.live--;
  }
}
