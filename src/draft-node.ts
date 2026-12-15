import { MapDraft } from './map-draft.js';
import { table } from './native-map.js';
import { arrayMethods } from './array-methods.js';
import { members } from './native-set.js';
import { SetDraft } from './set-draft.js';
import { CowError } from './types.js';
import { arrayLength, isObject, own, put, readOwn, shallow, type Meta } from './data.js';
import type { Session } from './session.js';
import { arrayFastMethod } from './shift.js';
// Shared empty extensible targets satisfy all ECMAScript Proxy invariants.
// Nothing ever writes to them; revoke() only detaches the individual Proxy.
const recordTarget: object = Object.create(null);
const arrayTarget: unknown[] = [];

/** Each draft has its own node and revocable proxy. The trap functions are
 * shared by every node. The handler itself is never returned to the caller. */
export class DraftNode implements ProxyHandler<object> {
  readonly array: boolean;
  readonly collection?: SetDraft | MapDraft;
  readonly parentIndex: number;
  children?: Map<string, DraftNode>;
  childArr?: (DraftNode | undefined)[];
  childCount = 0;
  firstChild?: DraftNode;
  dirty = false;
  dirtyChild?: DraftNode;
  nextDirty?: DraftNode;
  /** Private to this transaction's single finalize call. null marks an active
   * visit; an object is the completed value shared by all later visits. */
  declare published?: object | null;
  pendingKey?: string;
  pendingValue?: unknown;
  extra?: Record<string, unknown>;
  private buffered = 0;
  copy?: object;
  shifts?: number;
  /** One indexed deletion from the base, with no draft proxies copied into surviving slots. */
  declare removedIndex?: number;
  /** Exact size metadata verified by a single dense array operation on a clean base. */
  declare verifiedMeta?: Meta;
  /** First insertion into a clean record. A subsequent direct write invalidates this proof. */
  declare insertedKey?: string;
  /** First deletion from a clean record. A subsequent direct write invalidates this proof. */
  declare deletedKey?: string;
  private _arity: number;
  readonly proxy: object;
  readonly revoke: () => void;

  constructor(
    readonly session: Session,
    readonly base: object,
    readonly parent: DraftNode | undefined,
    readonly parentKey: string | undefined,
    parentIndex = parent?.array && parentKey !== undefined ? Number(parentKey) : -1,
    readonly baseMeta?: Meta,
  ) {
    this.array = Array.isArray(base);
    this.parentIndex = parentIndex;
    // Snapshot admission rules exclude both collection kinds in an ordinary
    // session, including inside the rows visited by a read-only array search.
    if (session.allowCollections) {
      const values = members(base),
        map = table(base);
      if (values || map) {
        session.budget.allocation?.reserve(16);
        this.collection = values ? new SetDraft(this, values) : new MapDraft(this, map!);
      }
    }
    this._arity = baseMeta !== undefined ? baseMeta.arity : this.array ? (base as unknown[]).length : -1;
    // Proxy invariants are checked against a shared empty, extensible target.
    // Writes go to the session copy. An array target's permanent length
    // property stays writable, so its descriptor can report the draft length.
    const draft = Proxy.revocable(this.array ? arrayTarget : recordTarget, this);
    this.proxy = draft.proxy;
    this.revoke = draft.revoke;
  }
  get arity(): number {
    return this._arity >= 0 ? this._arity : (this._arity = this.session.store.info(this.base, this.session.budget).arity);
  }
  set arity(n: number) {
    this._arity = n;
  }
  get source(): object {
    return this.copy ?? this.base;
  }
  /** The inline assignment always replaces an existing scalar slot. Own keys,
   * descriptors and array length therefore still come from the backing container. */
  value(key: string): unknown {
    if (this.pendingKey === key) return this.pendingValue;
    return this.extra && own(this.extra, key) ? this.extra[key] : readOwn(this.source, key);
  }
  /** Existing slots keep their order and descriptors. Extra assignments need
   * storage only after the inline key fills. Dense writes switch to the copy. */
  buffer(key: string, value: unknown): void {
    this.forget(key);
    if (this.pendingKey === undefined || this.pendingKey === key) {
      this.pendingKey = key;
      this.pendingValue = value;
      return;
    }
    const extra = (this.extra ??= Object.create(null) as Record<string, unknown>);
    if (!own(extra, key)) this.buffered++;
    extra[key] = value;
    if (this.buffered >= 32 || this.buffered + 1 >= this.arity) this.materialize();
  }
  get hasChildren(): boolean {
    return this.firstChild !== undefined || this.childCount !== 0 || (this.children !== undefined && this.children.size !== 0);
  }
  get attachedCount(): number {
    return Number(this.firstChild !== undefined) + this.childCount + (this.children?.size ?? 0);
  }
  childAt(idx: number, key: string): DraftNode | undefined {
    if (this.firstChild?.parentIndex === idx) return this.firstChild;
    if (this.childArr !== undefined) {
      const c = this.childArr[idx];
      if (c !== undefined) return c;
    }
    return this.children?.get(key);
  }
  child(key: string): DraftNode | undefined {
    if (this.firstChild?.parentKey === key) return this.firstChild;
    if (this.childArr !== undefined) {
      const idx = +key;
      if (idx < this.childArr.length) {
        const c = this.childArr[idx];
        if (c !== undefined && c.parentKey === key) return c;
      }
    }
    return this.children?.get(key);
  }
  remember(key: string, child: DraftNode): void {
    if (!this.session.budget.allocation) {
      if (!this.firstChild || this.firstChild.parentKey === key) {
        this.firstChild = child;
        return;
      }
      if ((this.array || this.collection !== undefined) && child.parentIndex >= 0 && child.parentIndex < 4096) {
        const arr = (this.childArr ??= []);
        if (arr[child.parentIndex] === undefined) this.childCount++;
        arr[child.parentIndex] = child;
        return;
      }
    }
    (this.children ??= new Map()).set(key, child);
  }
  clearChildren(): void {
    this.firstChild = undefined;
    if (this.childArr !== undefined) {
      this.childArr.length = 0;
      this.childCount = 0;
    }
    this.children?.clear();
  }
  forget(key: string): void {
    if (this.firstChild?.parentKey === key) {
      this.firstChild = undefined;
      return;
    }
    if (this.childArr !== undefined) {
      const idx = +key;
      if (idx < this.childArr.length && this.childArr[idx]?.parentKey === key) {
        this.childArr[idx] = undefined;
        this.childCount--;
        return;
      }
    }
    this.children?.delete(key);
  }
  /** Flush a pending scalar before a structural edit, or before publication.
   * A direct shift can skip a removed prefix only when no write is pending. */
  materialize(start = 0): object {
    if (!this.copy) this.copy = shallow(this.base, this.session.budget, this.arity, start);
    // Buffered entries always replace existing own data slots on this.base,
    // so writing to a null-proto record or an unshifted dense array copy cannot
    // dispatch to an inherited setter.
    if (this.pendingKey !== undefined) {
      if (!this.array) (this.copy as Record<string, unknown>)[this.pendingKey] = this.pendingValue;
      else if (start === 0) (this.copy as unknown[])[Number(this.pendingKey)] = this.pendingValue;
      else put(this.copy, this.pendingKey, this.pendingValue, this.session.budget);
      this.pendingKey = undefined;
      this.pendingValue = undefined;
    }
    if (this.extra) {
      for (const key in this.extra) {
        this.session.budget.spend();
        if (!this.array) (this.copy as Record<string, unknown>)[key] = this.extra[key];
        else if (start === 0) (this.copy as unknown[])[Number(key)] = this.extra[key];
        else put(this.copy, key, this.extra[key], this.session.budget);
      }
      this.extra = undefined;
      this.buffered = 0;
    }
    return this.copy;
  }
  get(_target: object, key: PropertyKey): unknown {
    this.session.check();
    if (this.collection) return this.collection.get(key);
    if (!this.array) {
      if (typeof key !== 'string') return undefined;
      // Record bases and private copies have null prototypes and own data only,
      // so missing keys evaluate directly to undefined without Object.hasOwn.
      const raw =
        this.pendingKey === key
          ? this.pendingValue
          : this.extra !== undefined && own(this.extra, key)
            ? this.extra[key]
            : ((this.copy ?? this.base) as Record<string, unknown>)[key];
      return isObject(raw) ? this.session.readObject(this, key, raw) : raw;
    }
    if (key === 'length') return ((this.copy ?? this.base) as unknown[]).length;
    if (typeof key === 'string') {
      const c = key.charCodeAt(0);
      if (c >= 48 && c <= 57) {
        const src = (this.copy ?? this.base) as unknown[];
        const idx = +key;
        if (idx < src.length && (this._arity === src.length || own(src, key)) && String(idx) === key) {
          const raw =
            this.pendingKey === key ? this.pendingValue : this.extra !== undefined && own(this.extra, key) ? this.extra[key] : src[idx];
          return isObject(raw) ? this.session.readArrayObject(this, idx, key, raw) : raw;
        }
        return undefined;
      }
      const fast = arrayFastMethod(this, key);
      if (fast !== undefined) return fast;
    }
    return arrayMethods.get(key);
  }
  set(_target: object, key: PropertyKey, value: unknown, receiver: unknown): boolean {
    this.session.check();
    if (receiver !== this.proxy) throw new CowError('DRAFT', 'Foreign receiver');
    if (typeof key !== 'string') throw new CowError('KEY', 'Symbol writes are unsupported');
    this.session.write(this, key, value);
    return true;
  }
  deleteProperty(_target: object, key: PropertyKey): boolean {
    this.session.check();
    if (typeof key !== 'string') throw new CowError('KEY', 'Symbol deletion is unsupported');
    this.session.delete(this, key);
    return true;
  }
  has(_target: object, key: PropertyKey): boolean {
    this.session.check();
    if (this.collection) return this.collection.get(key) !== undefined;
    return own(this.source, key) || (this.array && arrayMethods.has(key));
  }
  ownKeys(): (string | symbol)[] {
    this.session.check();
    this.session.budget.allocation?.reserve(1 + this.arity + Number(this.array));
    const keys = Reflect.ownKeys(this.source);
    this.session.budget.spend(keys.length);
    return keys;
  }
  getOwnPropertyDescriptor(_target: object, key: PropertyKey): PropertyDescriptor | undefined {
    this.session.check();
    if (typeof key !== 'string' || !own(this.source, key)) return undefined;
    this.session.budget.allocation?.reserve(5); // Returned descriptor and its fields.
    if (this.array && key === 'length') {
      return { value: arrayLength(this.source), writable: true, enumerable: false, configurable: false };
    }
    // A descriptor must expose exactly the same revocable child as ordinary reads.
    return { value: this.session.read(this, key), writable: true, enumerable: true, configurable: true };
  }
  defineProperty(): never {
    this.session.check();
    throw new CowError('DRAFT', 'Property definition is unsupported');
  }
  setPrototypeOf(): never {
    this.session.check();
    throw new CowError('DRAFT', 'Prototype mutation is unsupported');
  }
  preventExtensions(): never {
    this.session.check();
    throw new CowError('DRAFT', 'Draft must remain extensible');
  }
  getPrototypeOf(): null {
    this.session.check();
    return null;
  }
  isExtensible(): boolean {
    this.session.check();
    return true;
  }
}
