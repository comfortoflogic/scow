import { arrayLength, Budget, indexOf, isAnyDraft, isObject, own, ownData, readOwn, safeKey, type Store } from './data.js';
import { table } from './native-map.js';
import { members } from './native-set.js';
import { MapDraft } from './map-draft.js';
import { SetDraft } from './set-draft.js';
import { Session } from './session.js';
import { validateSnapshot } from './schema.js';
import { CowError, type OperationOptions, type StandardSchemaV1 } from './types.js';

export type ImmerPatchOp = 'add' | 'replace' | 'remove';

export interface ImmerPatch {
  readonly op: ImmerPatchOp;
  readonly path: readonly (string | number | object)[];
  readonly value?: unknown;
}

export type ImmerPatchListener = (patches: readonly ImmerPatch[], inversePatches: readonly ImmerPatch[]) => void;

export interface ImmerApplyOptions extends OperationOptions {
  /** Optional policy hook called for each frozen Immer patch before application. Must return strictly true. */
  readonly authorize?: ((patch: Readonly<ImmerPatch>) => boolean) | undefined;
  /** Optional synchronous Standard Schema v1 validator run once on the final candidate snapshot. */
  readonly schema?: StandardSchemaV1 | undefined;
}

function pushPatch(out: ImmerPatch[], patch: ImmerPatch, maxPatches: number): void {
  if (out.length >= maxPatches) throw new CowError('LIMIT', 'Too many patches');
  out.push(Object.freeze(patch));
}

/** Generate Immer-compatible `{ op: 'add' | 'replace' | 'remove', path, value }`
 * patches directly between two owned scow snapshots. Reference equality prunes
 * unchanged subtrees in O(1). */
export function diffImmer(a: unknown, b: unknown, store: Store, budget: Budget): readonly ImmerPatch[] {
  const out: ImmerPatch[] = [];
  const maxPatches = store.limits.maxPatches;
  const path: (string | number | object)[] = [];

  const visit = (left: unknown, right: unknown): void => {
    budget.spend();
    if (Object.is(left, right)) return;
    if (!isObject(left) || !isObject(right)) {
      pushPatch(out, { op: 'replace', path: Object.freeze(path.slice()), value: right }, maxPatches);
      return;
    }
    const leftArr = Array.isArray(left);
    const rightArr = Array.isArray(right);
    if (leftArr !== rightArr) {
      pushPatch(out, { op: 'replace', path: Object.freeze(path.slice()), value: right }, maxPatches);
      return;
    }
    if (leftArr) {
      const la = left as unknown[];
      const ra = right as unknown[];
      const shared = Math.min(la.length, ra.length);
      for (let i = 0; i < shared; i++) {
        path.push(i);
        visit(la[i], ra[i]);
        path.pop();
      }
      if (ra.length > la.length) {
        for (let i = la.length; i < ra.length; i++) {
          budget.spend();
          pushPatch(out, { op: 'add', path: Object.freeze([...path, i]), value: ra[i] }, maxPatches);
        }
      } else if (ra.length < la.length) {
        for (let i = la.length - 1; i >= ra.length; i--) {
          budget.spend();
          pushPatch(out, { op: 'remove', path: Object.freeze([...path, i]) }, maxPatches);
        }
      }
      return;
    }
    const leftMap = table(left);
    const rightMap = table(right);
    if (leftMap || rightMap) {
      if (!leftMap || !rightMap) {
        pushPatch(out, { op: 'replace', path: Object.freeze(path.slice()), value: right }, maxPatches);
        return;
      }
      for (const [k, v] of leftMap.entries(budget)) {
        budget.spend();
        if (!rightMap.has(k, budget)) {
          pushPatch(out, { op: 'remove', path: Object.freeze([...path, k as string | number | object]) }, maxPatches);
        } else {
          path.push(k as string | number | object);
          visit(v, rightMap.value(k, budget));
          path.pop();
        }
      }
      for (const [k, v] of rightMap.entries(budget)) {
        budget.spend();
        if (!leftMap.has(k, budget)) {
          pushPatch(out, { op: 'add', path: Object.freeze([...path, k as string | number | object]), value: v }, maxPatches);
        }
      }
      return;
    }
    const leftSet = members(left);
    const rightSet = members(right);
    if (leftSet || rightSet) {
      if (!leftSet || !rightSet) {
        pushPatch(out, { op: 'replace', path: Object.freeze(path.slice()), value: right }, maxPatches);
        return;
      }
      let idx = 0;
      for (const v of leftSet.values(budget)) {
        budget.spend();
        if (!rightSet.has(v, budget)) {
          pushPatch(out, { op: 'remove', path: Object.freeze([...path, idx]), value: v }, maxPatches);
        }
        idx++;
      }
      idx = 0;
      for (const v of rightSet.values(budget)) {
        budget.spend();
        if (!leftSet.has(v, budget)) {
          pushPatch(out, { op: 'add', path: Object.freeze([...path, idx]), value: v }, maxPatches);
        }
        idx++;
      }
      return;
    }
    // Plain canonical records
    const leftKeys = store.keys(left, budget);
    const rightKeys = store.keys(right, budget);
    budget.spend(leftKeys.length + rightKeys.length);
    for (let i = 0; i < leftKeys.length; i++) {
      const k = leftKeys[i]!;
      if (!own(right, k)) {
        pushPatch(out, { op: 'remove', path: Object.freeze([...path, k]) }, maxPatches);
      } else {
        path.push(k);
        visit(readOwn(left, k), readOwn(right, k));
        path.pop();
      }
    }
    for (let i = 0; i < rightKeys.length; i++) {
      const k = rightKeys[i]!;
      if (!own(left, k)) {
        pushPatch(out, { op: 'add', path: Object.freeze([...path, k]), value: readOwn(right, k) }, maxPatches);
      }
    }
  };

  visit(a, b);
  return Object.freeze(out);
}

function checkPlainRecord(v: unknown): object {
  if (!isObject(v) || isAnyDraft(v) || Array.isArray(v)) throw new CowError('PATCH', 'Patch must be a plain record');
  const proto = Object.getPrototypeOf(v);
  if (proto !== null && proto !== Object.prototype) throw new CowError('PATCH', 'Invalid patch prototype');
  return v;
}

function checkDenseArray(v: unknown, max: number, budget: Budget): number {
  if (!isObject(v) || isAnyDraft(v) || !Array.isArray(v) || Object.getPrototypeOf(v) !== Array.prototype) {
    throw new CowError('PATCH', 'Expected ordinary array');
  }
  const len = ownData(v, 'length', budget, false);
  if (typeof len !== 'number' || !Number.isSafeInteger(len) || len < 0 || len > max) {
    throw new CowError('LIMIT', 'Patch array length exceeded');
  }
  const keys = Reflect.ownKeys(v);
  budget.spend(keys.length);
  if (keys.length !== len + 1) throw new CowError('PATCH', 'Patch arrays must be dense');
  return len;
}

function normalizeImmerBatch(rawBatch: unknown, store: Store, budget: Budget): readonly ImmerPatch[] {
  const limits = store.limits;
  const count = checkDenseArray(rawBatch, limits.maxPatches, budget);
  const batch: ImmerPatch[] = [];
  for (let i = 0; i < count; i++) {
    budget.spend();
    const raw = checkPlainRecord(ownData(rawBatch as object, String(i), budget));
    const keys = Reflect.ownKeys(raw);
    budget.spend(keys.length);
    const op = ownData(raw, 'op', budget);
    if (op !== 'add' && op !== 'replace' && op !== 'remove') {
      throw new CowError('PATCH', 'Unknown Immer patch op');
    }
    const hasValue = own(raw, 'value');
    if (op !== 'remove' && !hasValue) throw new CowError('PATCH', 'Patch requires value');
    for (let j = 0; j < keys.length; j++) {
      const k = keys[j];
      if (k !== 'op' && k !== 'path' && k !== 'value') throw new CowError('PATCH', 'Unexpected patch field');
    }
    const rawPath = ownData(raw, 'path', budget);
    const pathLen = checkDenseArray(rawPath, limits.maxDepth, budget);
    const path: (string | number | object)[] = [];
    for (let j = 0; j < pathLen; j++) {
      budget.spend();
      const seg = ownData(rawPath as object, String(j), budget);
      if (typeof seg === 'string') {
        safeKey(seg, limits);
        path.push(seg);
      } else if (typeof seg === 'number') {
        if (!Number.isSafeInteger(seg) || seg < 0 || Object.is(seg, -0)) {
          throw new CowError('PATCH', 'Invalid numeric path segment');
        }
        path.push(seg);
      } else if (isObject(seg)) {
        // Object path segments are valid for Map keys; admit safely before authorization.
        path.push(store.import(seg, budget, limits.maxDepth, true) as object);
      } else {
        throw new CowError('PATCH', 'Invalid path segment type');
      }
    }
    const frozenPath = Object.freeze(path);
    if (hasValue) {
      const rawVal = ownData(raw, 'value', budget);
      const value = store.import(rawVal, budget, limits.maxDepth, true);
      batch.push(Object.freeze({ op, path: frozenPath, value }));
    } else {
      batch.push(Object.freeze({ op, path: frozenPath }));
    }
  }
  return Object.freeze(batch);
}

function arrayIndexSegment(seg: string | number | object): number | undefined {
  if (typeof seg === 'number') return Number.isSafeInteger(seg) && seg >= 0 && !Object.is(seg, -0) ? seg : undefined;
  if (typeof seg === 'string') return indexOf(seg);
  return undefined;
}

/** Validate and apply Immer `{ op: 'add' | 'replace' | 'remove', path, value }`
 * patches atomically through scow's private draft session. */
export function applyImmerPatches<T>(
  store: Store,
  base: T,
  rawPatches: readonly ImmerPatch[],
  options: ImmerApplyOptions | undefined,
  defaultAutoFreeze: boolean,
): T {
  const autoFreeze = options?.autoFreeze ?? defaultAutoFreeze;
  const budget = new Budget(store.limits, options?.signal, undefined, autoFreeze);
  budget.check();
  if (options?.authorize !== undefined && typeof options.authorize !== 'function') {
    throw new CowError('TYPE', 'Authorize policy must be a function');
  }
  // Admit and normalize the full patch batch before touching state or calling policy.
  const patches = normalizeImmerBatch(rawPatches, store, budget);

  // Admit raw base object if not already owned by this store.
  let root: unknown = base;
  let aliases: Map<object, object | null> | undefined;
  if (isObject(base)) {
    if (!store.has(base)) {
      aliases = new Map<object, object | null>();
      root = store.importRoot(base, budget, true, aliases);
    }
  }

  if (patches.length === 0) {
    if (options?.schema !== undefined && isObject(root)) {
      validateSnapshot(options.schema, root, store, budget);
    }
    return root as T;
  }

  // Handle scalar/primitive root or leading root replacements cleanly before entering a session.
  let startIndex = 0;
  while (startIndex < patches.length && patches[startIndex]!.path.length === 0) {
    const patch = patches[startIndex]!;
    budget.spend();
    if (options?.authorize && options.authorize(patch) !== true) {
      throw new CowError('AUTHORIZATION', 'Patch operation denied');
    }
    if (patch.op === 'remove') {
      root = undefined;
    } else {
      root = patch.value;
    }
    startIndex++;
  }

  if (startIndex === patches.length) {
    if (options?.schema !== undefined && isObject(root)) {
      validateSnapshot(options.schema, root, store, budget);
    }
    return root as T;
  }

  if (!isObject(root)) {
    throw new CowError('PATCH', 'Cannot apply nested patch to a primitive root');
  }

  // Apply remaining patches inside an atomic private session.
  let currentRoot: unknown = root;
  let i = startIndex;
  while (i < patches.length) {
    if (!isObject(currentRoot)) {
      throw new CowError('PATCH', 'Cannot apply nested patch to a primitive root');
    }
    const nextRoot = Session.run(
      store,
      budget,
      currentRoot,
      (session) => {
        if (aliases) session.inputAliases = aliases;
        let replacedRoot: { value: unknown } | undefined;
        for (; i < patches.length; i++) {
          const patch = patches[i]!;
          session.check();
          if (options?.authorize && options.authorize(patch) !== true) {
            throw new CowError('AUTHORIZATION', 'Patch operation denied');
          }
          if (patch.path.length === 0) {
            replacedRoot = { value: patch.op === 'remove' ? undefined : patch.value };
            i++;
            break;
          }
          // Locate parent container along path[0 .. length - 2].
          let parent = session.stateOf(session.draft)!;
          for (let d = 0; d < patch.path.length - 1; d++) {
            session.check();
            const seg = patch.path[d]!;
            let next: unknown;
            if (parent.collection instanceof MapDraft) {
              const mapProxy = parent.proxy as Map<unknown, unknown>;
              const resolvedKey = isObject(seg) ? (session.inputAliases?.get(seg) ?? seg) : seg;
              if (!mapProxy.has(resolvedKey)) throw new CowError('PATCH', 'Missing Map path segment');
              next = mapProxy.get(resolvedKey);
            } else if (parent.collection instanceof SetDraft) {
              if (typeof seg !== 'number') throw new CowError('PATCH', 'Invalid Set path segment');
              next = parent.collection.at(seg);
            } else if (parent.array) {
              const idx = arrayIndexSegment(seg);
              if (idx === undefined || idx >= arrayLength(parent.source)) {
                throw new CowError('PATCH', 'Missing array path segment');
              }
              const rawElem = parent.value(String(idx));
              if (!isObject(rawElem)) throw new CowError('PATCH', 'Path traverses a scalar');
              next = session.readArrayObject(parent, idx, String(idx), rawElem);
            } else {
              if (typeof seg !== 'string') throw new CowError('PATCH', 'Record path key must be a string');
              safeKey(seg, store.limits);
              if (!own(parent.source, seg)) throw new CowError('PATCH', 'Missing path segment');
              next = session.read(parent, seg);
            }
            const nextNode = isObject(next) ? session.stateOf(next) : undefined;
            if (!nextNode) throw new CowError('PATCH', 'Path traverses a scalar');
            parent = nextNode;
          }

          const leaf = patch.path[patch.path.length - 1]!;
          if (parent.collection instanceof MapDraft) {
            const mapProxy = parent.proxy as Map<unknown, unknown>;
            const resolvedKey = isObject(leaf) ? (session.inputAliases?.get(leaf) ?? leaf) : leaf;
            if (patch.op === 'remove') mapProxy.delete(resolvedKey);
            else mapProxy.set(resolvedKey, patch.value);
          } else if (parent.collection instanceof SetDraft) {
            const setProxy = parent.proxy as Set<unknown>;
            if (patch.op === 'remove') {
              if (!own(patch, 'value')) throw new CowError('PATCH', 'Set remove patch requires value');
              setProxy.delete(patch.value);
            } else {
              setProxy.add(patch.value);
            }
          } else if (parent.array) {
            if (patch.op === 'replace' && leaf === 'length') {
              session.write(parent, 'length', patch.value);
            } else if (patch.op === 'add' && leaf === '-') {
              (parent.proxy as unknown[]).push(patch.value);
            } else {
              const idx = arrayIndexSegment(leaf);
              if (idx === undefined) throw new CowError('PATCH', 'Invalid array index');
              const len = arrayLength(parent.source);
              if (patch.op === 'add') {
                if (idx === len) (parent.proxy as unknown[]).push(patch.value);
                else if (idx < len) (parent.proxy as unknown[]).splice(idx, 0, patch.value);
                else throw new CowError('PATCH', 'Array index out of bounds');
              } else if (patch.op === 'replace') {
                if (idx >= len) throw new CowError('PATCH', 'Array index out of bounds');
                session.write(parent, String(idx), patch.value);
              } else {
                if (idx >= len) throw new CowError('PATCH', 'Array index out of bounds');
                (parent.proxy as unknown[]).splice(idx, 1);
              }
            }
          } else {
            if (typeof leaf !== 'string') throw new CowError('PATCH', 'Record key must be a string');
            safeKey(leaf, store.limits);
            if (patch.op === 'remove') session.delete(parent, leaf);
            else session.write(parent, leaf, patch.value);
          }
        }
        if (replacedRoot) return replacedRoot.value;
        return session.finish(false);
      },
      true,
    );
    currentRoot = nextRoot;
    aliases = undefined;
  }

  if (options?.schema !== undefined && isObject(currentRoot)) {
    validateSnapshot(options.schema, currentRoot, store, budget);
  }
  return currentRoot as T;
}
