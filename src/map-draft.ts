import { isAnyDraft, assertArrayLength, isObject } from './data.js';
import { DraftMembers } from './draft-members.js';
import type { DraftNode } from './draft-node.js';
import type { OrderedMap } from './native-map.js';
import { CowError } from './types.js';
import { finishMap } from './finish-map.js';
import { end, entryValue } from './collection-store.js';
import { iterateMap } from './map-iteration.js';

const callFn = Function.prototype.call;

/** Keys always remain frozen. Each value occurrence gets its own child edge,
 * including when the same object is stored under two different keys. */
export class MapDraft {
  readonly order: DraftMembers<OrderedMap>;
  writes?: Map<unknown, unknown>;
  tokens?: Map<unknown, string>;

  constructor(
    readonly node: DraftNode,
    readonly base: OrderedMap,
  ) {
    this.order = new DraftMembers(base, this.session.budget);
  }
  private get session() {
    return this.node.session;
  }
  private key(k: unknown) {
    return isObject(k) ? (this.session.inputAliases?.get(k) ?? k) : k;
  }
  raw(k: unknown) {
    return this.writes !== undefined && this.writes.has(k) ? this.writes.get(k) : this.base.value(k, this.session.budget);
  }
  token(k: unknown) {
    return this.tokens?.get(k) ?? '';
  }
  private read(k: unknown) {
    if (this.writes !== undefined && this.writes.size !== 0 && this.writes.has(k)) return this.draftValue(k, this.writes.get(k), true);
    if (this.order.cleared || this.order.hasRemoved(k)) return undefined;
    const entry = this.base.entry(k, this.session.budget);
    return entry !== undefined ? this.draftValue(k, entryValue(this.base.state, entry), false) : undefined;
  }
  draftValue(k: unknown, value: unknown, mayBeDraft = true) {
    if (!isObject(value)) return value;
    const tokens = (this.tokens ??= new Map());
    let token = tokens.get(k);
    if (!token) {
      this.session.budget.allocation?.reserve(2);
      const id = tokens.size + 1;
      tokens.set(k, (token = String(id)));
      return this.session.readFreshObject(this.node, token, value, mayBeDraft, id);
    }
    return this.session.readObject(this.node, token, value, mayBeDraft);
  }
  private lookup = (k: unknown) => {
    this.session.check();
    return this.read(this.key(k));
  };
  private has = (k: unknown) => {
    this.session.check();
    return this.order.has(this.key(k));
  };
  private write = (key: unknown, value: unknown) => {
    this.session.check();
    let k = this.key(key);
    if (isObject(k) && isAnyDraft(k)) throw new CowError('DRAFT', 'Map keys must be immutable');
    const exists = this.order.has(k);
    if (!exists) {
      assertArrayLength(this.order.size + 1, this.session.store.limits);
      k = this.session.normalize(k);
      if (isObject(key) && isObject(k)) {
        this.session.budget.allocation?.reserve(1);
        (this.session.inputAliases ??= new Map()).set(key, k);
      }
      const owned = isObject(key) && value === key ? k : this.session.normalize(value);
      this.session.budget.allocation?.reserve(2);
      this.session.mark(this.node);
      this.order.add(k);
      (this.writes ??= new Map()).set(k, owned);
      return this.node.proxy;
    }
    const token = this.token(k),
      child = this.node.child(token);
    if (child && value === child.proxy) return this.node.proxy;
    const owned = isObject(key) && value === key ? k : this.session.normalize(value);
    if (!child?.dirty && Object.is(owned, this.raw(k))) {
      this.node.forget(token);
      return this.node.proxy;
    }
    this.session.budget.allocation?.reserve(2);
    this.session.mark(this.node);
    this.node.forget(token);
    (this.writes ??= new Map()).set(k, owned);
    return this.node.proxy;
  };
  private remove = (key: unknown) => {
    this.session.check();
    const k = this.key(key);
    if (!this.order.has(k)) return false;
    this.session.mark(this.node);
    this.node.forget(this.token(k));
    this.writes?.delete(k);
    return this.order.delete(k);
  };
  private clear = () => {
    this.session.check();
    if (!this.order.size) return;
    this.session.mark(this.node);
    this.node.clearChildren();
    this.order.clear();
    this.writes?.clear();
  };
  private keys = () => {
    this.session.check();
    return iterateMap(this, 'keys');
  };
  private values = () => {
    this.session.check();
    return iterateMap(this, 'values');
  };
  private entries = () => {
    this.session.check();
    return iterateMap(this, 'entries');
  };
  private forEach = (fn: Function, receiver?: unknown) => {
    this.session.check();
    if (typeof fn !== 'function') throw new TypeError('Expected a callback');
    const { order, base } = this;
    const { ctx, state } = base;
    const proxy = this.node.proxy;
    if (!order.cleared) {
      let k = state.first;
      // Fast loop while the Map draft remains completely clean.
      if (!this.node.dirty) {
        while (k !== end) {
          const entry = ctx.getOwned(state, k, order.budget)!;
          const next = entry.next;
          this.session.check();
          const raw = entry.slot === undefined ? entry.value : state.values!.get(entry.slot);
          const val = isObject(raw) ? this.draftValue(k, raw, false) : raw;
          callFn.call(fn, receiver, val, k, proxy);
          k = next;
          if (this.node.dirty) break;
        }
      }
      if (!order.cleared) {
        while (k !== end) {
          const entry = ctx.getOwned(state, k, order.budget)!;
          const next = entry.next;
          if (!order.hasRemoved(k)) {
            this.session.check();
            const writes = this.writes;
            const fromWrites = writes !== undefined && writes.size !== 0 && writes.has(k);
            const raw = fromWrites ? writes!.get(k) : entryValue(state, entry);
            const val = isObject(raw) ? this.draftValue(k, raw, fromWrites) : raw;
            callFn.call(fn, receiver, val, k, proxy);
          }
          if (order.cleared) break;
          k = next;
        }
      }
    }
    const tail = order.promoteAdded();
    if (tail !== undefined && tail.size !== 0) {
      for (const k of tail) {
        this.session.check();
        const raw = this.writes!.get(k);
        const val = isObject(raw) ? this.draftValue(k, raw, true) : raw;
        callFn.call(fn, receiver, val, k, proxy);
      }
    }
  };
  get(k: PropertyKey): unknown {
    switch (k) {
      case 'size':
        return this.order.size;
      case 'get':
        return this.lookup;
      case 'has':
        return this.has;
      case 'set':
        return this.write;
      case 'delete':
        return this.remove;
      case 'clear':
        return this.clear;
      case 'keys':
        return this.keys;
      case 'values':
        return this.values;
      case 'entries':
      case Symbol.iterator:
        return this.entries;
      case 'forEach':
        return this.forEach;
    }
  }
  private keyAt(index: number | string) {
    if (typeof index !== 'number' || index >= this.order.size) throw new CowError('PATCH', 'Invalid Map position');
    let i = 0;
    for (const k of this.order) {
      this.session.check();
      if (i++ === index) return k;
    }
    throw new CowError('PATCH', 'Missing Map position');
  }
  at(index: number | string) {
    return this.read(this.keyAt(index));
  }
  replaceAt(index: number | string, v: unknown) {
    this.write(this.keyAt(index), v);
  }
  reset(entries: Map<unknown, unknown>) {
    this.clear();
    for (const [k, v] of entries) this.write(k, v);
  }
  changes() {
    const writes = this.writes;
    this.session.budget.allocation?.reserve(1 + (writes?.size ?? 0));
    const keys = writes !== undefined ? new Set(writes.keys()) : new Set<unknown>();
    if (this.tokens !== undefined) {
      for (const [k, token] of this.tokens) {
        this.session.check();
        if (this.node.child(token)?.dirty && !keys.has(k)) {
          this.session.budget.allocation?.reserve(1);
          keys.add(k);
        }
      }
    }
    return keys;
  }
  finish(resolve: (key: string, raw: unknown) => unknown, _withPatches?: boolean, resolveNode?: (child: DraftNode) => object) {
    return finishMap(
      this,
      (k, knownBase) => {
        const v = this.writes !== undefined && this.writes.size !== 0 && this.writes.has(k) ? this.writes.get(k) : knownBase;
        return isObject(v) ? resolve(this.token(k), v) : v;
      },
      resolveNode,
    );
  }
}
