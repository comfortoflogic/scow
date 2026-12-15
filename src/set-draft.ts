import { isAnyDraft, assertArrayLength, isObject } from './data.js';
import type { DraftNode } from './draft-node.js';
import { finishSet } from './finish-set.js';
import { DraftMembers } from './draft-members.js';
import type { OrderedMembers } from './ordered-members.js';
import { CowError } from './types.js';

const callFn = Function.prototype.call;

/** Membership keys stay stable while a child draft changes. Resolve children
 * only at commit, so editing a member never moves it to the end of iteration. */
export class SetDraft {
  private readonly current: DraftMembers;
  private tokens?: WeakMap<object, string>;
  private originals?: WeakMap<object, unknown>;
  private serial = 0;
  constructor(
    private readonly node: DraftNode,
    base: OrderedMembers,
  ) {
    this.current = new DraftMembers(base, this.session.budget);
  }
  private get session() {
    return this.node.session;
  }
  private key(value: unknown) {
    return isObject(value) ? (this.originals?.get(value) ?? this.session.inputAliases?.get(value) ?? value) : value;
  }
  private read(value: unknown, mayBeDraft = true) {
    if (!isObject(value)) return value;
    const tokens = (this.tokens ??= new WeakMap());
    let token = tokens.get(value);
    if (!token) {
      this.session.budget.allocation?.reserve(2);
      const id = ++this.serial;
      tokens.set(value, (token = String(id)));
      const proxy = this.session.readFreshObject(this.node, token, value, mayBeDraft, id) as object;
      (this.originals ??= new WeakMap()).set(proxy, value);
      return proxy;
    }
    const proxy = this.session.readObject(this.node, token, value, mayBeDraft) as object;
    (this.originals ??= new WeakMap()).set(proxy, value);
    return proxy;
  }
  private add = (value: unknown) => {
    this.session.check();
    const key = this.key(value);
    if (!this.current.has(key)) {
      const owned = this.session.normalize(isObject(value) && isAnyDraft(value) ? value : key);
      if (owned === key || !this.current.has(owned)) {
        assertArrayLength(this.current.size + 1, this.session.store.limits);
        this.session.mark(this.node);
        this.session.budget.allocation?.reserve(2);
        this.current.add(owned);
      }
      if (isObject(value)) (this.originals ??= new WeakMap()).set(value, owned);
    }
    return this.node.proxy;
  };
  private remove = (value: unknown) => {
    this.session.check();
    const key = this.key(value);
    if (!this.current.has(key)) return false;
    this.session.mark(this.node);
    if (isObject(key) && this.tokens) {
      const token = this.tokens.get(key);
      if (token) this.node.forget(token);
    }
    return this.current.delete(key);
  };
  private clear = () => {
    this.session.check();
    if (this.current.size) this.session.mark(this.node);
    this.node.clearChildren();
    this.current.clear();
  };
  private has = (value: unknown) => {
    this.session.check();
    return this.current.has(this.key(value));
  };
  private iterator(entries: boolean) {
    this.session.check();
    // The iterator follows subsequent additions, deletions and clear().
    const source = this.current.values();
    return this.iterate(source, entries);
  }
  private *iterate(source: Iterator<unknown>, entries: boolean) {
    while (true) {
      this.session.check();
      const item = source.next();
      if (item.done) return;
      const value = this.read(item.value, this.current.addedSize !== 0);
      yield entries ? [value, value] : value;
    }
  }
  private values = () => this.iterator(false);
  private entries = () => this.iterator(true);
  private forEach = (fn: Function, receiver?: unknown) => {
    if (typeof fn !== 'function') throw new TypeError('Expected a callback');
    const proxy = this.node.proxy;
    for (const v of this.values()) callFn.call(fn, receiver, v, v, proxy);
  };
  get(key: PropertyKey): unknown {
    switch (key) {
      case 'size':
        return this.current.size;
      case 'has':
        return this.has;
      case 'keys':
      case 'values':
      case Symbol.iterator:
        return this.values;
      case 'entries':
        return this.entries;
      case 'forEach':
        return this.forEach;
      case 'add':
        return this.add;
      case 'delete':
        return this.remove;
      case 'clear':
        return this.clear;
      default:
        return undefined;
    }
  }
  /** Patches address insertion positions on the recipient's own version. */
  at(position: string | number) {
    if (typeof position !== 'number' || position >= this.current.size) throw new CowError('PATCH', 'Invalid Set position');
    let i = 0;
    for (const entry of this.current) {
      this.session.check();
      if (i++ === position) return this.read(entry);
    }
    throw new CowError('PATCH', 'Missing Set position');
  }
  splice(index: number, count: number, items: readonly unknown[]) {
    const current = this.current;
    if (index > current.size || count > current.size - index) throw new CowError('PATCH', 'Invalid Set range');
    const size = current.size - count + items.length;
    assertArrayLength(size, this.session.store.limits);
    this.session.budget.spend(current.size + items.length);
    this.session.budget.allocation?.reserve(1 + size);
    const next = new Set();
    let position = 0;
    for (const entry of current) {
      if (position === index) for (const item of items) next.add(item);
      if (position < index || position >= index + count) next.add(entry);
      position++;
    }
    if (index === current.size) for (const item of items) next.add(item);
    if (next.size !== size) throw new CowError('PATCH', 'Duplicate Set member');
    this.session.mark(this.node);
    for (const entry of current)
      if (isObject(entry) && !next.has(entry) && this.tokens) {
        const token = this.tokens.get(entry);
        if (token) this.node.forget(token);
      }
    this.current.clear();
    for (const entry of next) this.current.add(entry);
  }
  finish(resolve: (key: string, raw: unknown) => unknown, withPatches: boolean, _resolveNode?: (child: DraftNode) => object) {
    return finishSet(this.node, this.current, (raw) => (isObject(raw) ? resolve(this.tokens?.get(raw) ?? '', raw) : raw), withPatches);
  }
}
