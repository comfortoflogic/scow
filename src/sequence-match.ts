import { isObject, readOwn } from './data.js';
import type { Budget, Store } from './data.js';
import { sameData } from './schema.js';

// This number selects candidates only. Exact field comparisons and alias checks
// in reconciliation decide which old references can actually be published.
const mix = (hash: number, part: number): number => Math.imul(hash ^ part, 16777619) >>> 0;

/** Hash tables belong to one reconciliation. They cannot retain a version after
 * the call and every inserted object, bucket and position consumes its allowance. */
export class SequenceMatcher {
  private cache?: WeakMap<object, number>;
  private equal?: WeakMap<object, object>;
  private global?: Map<number, object[]>;
  constructor(
    private store: Store,
    private budget: Budget,
  ) {}

  private text(hash: number, text: string): number {
    this.budget.spend(text.length);
    for (let i = 0; i < text.length; i++) hash = mix(hash, text.charCodeAt(i));
    return mix(hash, text.length);
  }
  private hash(value: unknown): number {
    this.budget.spend();
    if (!isObject(value)) {
      if (typeof value === 'string') return this.text(1, value);
      if (typeof value === 'number') return this.text(2, Object.is(value, -0) ? '-0' : String(value));
      return value === true ? 3 : value === false ? 4 : value === null ? 5 : 6;
    }
    if (!this.cache) {
      this.budget.allocation?.reserve(1);
      this.cache = new WeakMap();
    }
    const cached = this.cache.get(value);
    if (cached !== undefined) return cached;
    let digest: number;
    if (Array.isArray(value)) {
      digest = 7;
      for (let i = 0; i < value.length; i++) digest = mix(digest, this.hash(value[i]));
    } else {
      digest = 8;
      for (const key of this.store.keys(value, this.budget)) {
        digest = mix(this.text(digest, key), this.hash(readOwn(value, key)));
      }
    }
    this.budget.allocation?.reserve(1);
    this.cache.set(value, digest);
    return digest;
  }
  private insert(index: Map<number, object[]>, item: object): void {
    const hash = this.hash(item);
    let bucket = index.get(hash);
    if (!bucket) {
      this.budget.allocation?.reserve(2);
      index.set(hash, (bucket = []));
    }
    this.budget.allocation?.reserve(1);
    bucket.push(item);
  }
  private take(index: Map<number, object[]>, hash: number, used: WeakSet<object>): object | undefined {
    const bucket = index.get(hash);
    while (bucket?.length) {
      this.budget.spend();
      const item = bucket.pop()!;
      if (!used.has(item)) return item;
    }
    return undefined;
  }
  /** Only a missing local correspondence requests global recovery. Index
   * each old object once, including descendants of already claimed parents. */
  relocated(root: object, next: object, used: WeakSet<object>): object | undefined {
    if (!this.global) {
      this.budget.allocation?.reserve(2);
      this.global = new Map();
      const seen = new WeakSet<object>();
      const collect = (node: object): void => {
        this.budget.spend();
        if (seen.has(node)) return;
        this.budget.allocation?.reserve(1);
        seen.add(node);
        if (!used.has(node)) this.insert(this.global!, node);
        const keys = this.store.keys(node, this.budget);
        this.budget.spend(keys.length);
        for (const key of keys) {
          const value = readOwn(node, key);
          if (isObject(value)) collect(value);
        }
      };
      collect(root);
    }
    return this.take(this.global, this.hash(next), used);
  }

  /** Delay indexing until a positional comparison fails. A collision, a
   * consumed candidate or a modified row can still use the positional match. */
  forArray(old: readonly unknown[], used: WeakSet<object>) {
    let index: Map<number, object[]> | undefined;
    return (at: number, next: object): unknown => {
      const positional = at < old.length ? old[at] : undefined;
      if (next === positional) return positional;
      if (!index && isObject(positional)) {
        if (!this.equal) {
          this.budget.allocation?.reserve(1);
          this.equal = new WeakMap();
        }
        if (sameData(positional, next, this.store, this.budget, this.equal)) return positional;
      }
      if (!index) {
        this.budget.allocation?.reserve(1);
        index = new Map();
        // Reverse insertion makes the first old occurrence the first candidate.
        for (let i = old.length - 1; i >= 0; i--) {
          this.budget.spend();
          const item = old[i];
          if (!isObject(item) || used.has(item)) continue;
          this.insert(index, item);
        }
      }
      const hash = this.hash(next);
      if (isObject(positional) && !used.has(positional) && this.hash(positional) === hash) return positional;
      return this.take(index, hash, used) ?? positional;
    };
  }
}
