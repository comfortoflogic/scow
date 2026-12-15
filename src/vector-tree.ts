import { addMeta, emptyMeta, type Budget, type Data, type Meta, type Store } from './data.js';

// Each node describes one logical sequence, independent of physical height.
// Leaves contain admitted values. Branch offsets are exclusive ending indices.
// Private arrays may be edited only by the transaction that allocated them.
const width = 32;
const minimum = width / 2;
/** A branching root has at least two children. Every level below it is half full. */
export function heightFits(node: Tree): boolean {
  return node.height === 0 || node.length >= 2 * minimum ** node.height;
}
// Split the last two groups evenly when taking a full group would strand a short tail.
function groupSize(remaining: number): number {
  return remaining > width && remaining < width + minimum ? Math.ceil(remaining / 2) : Math.min(width, remaining);
}
interface Common {
  owner: object;
  length: number;
  height: number;
  meta: Meta;
}
interface Leaf extends Common {
  values: Data[];
  children?: undefined;
}
interface Branch extends Common {
  children: Tree[];
  ends: number[];
}
export type Tree = Leaf | Branch;
export interface Context {
  store: Store;
  budget: Budget;
  owner: object;
}

function leaf(values: Data[], ctx: Context): Leaf {
  const meta = emptyMeta(ctx.budget);
  meta.arity = values.length;
  ctx.budget.spend(values.length + 1);
  for (const value of values) addMeta(meta, ctx.store.info(value, ctx.budget), 0, ctx.store.limits);
  ctx.budget.allocation?.reserve(6);
  return { owner: ctx.owner, values, height: 0, length: values.length, meta };
}
function branch(children: Tree[], ctx: Context): Branch {
  const meta = emptyMeta(ctx.budget),
    ends: number[] = [];
  ctx.budget.spend(children.length + 1);
  ctx.budget.allocation?.reserve(8 + children.length);
  for (const child of children) {
    meta.nodes += child.meta.nodes - 1;
    meta.units += child.meta.units;
    meta.depth = Math.max(meta.depth, child.meta.depth);
    meta.arity += child.length;
    ends.push(meta.arity);
  }
  return { owner: ctx.owner, height: children[0]!.height + 1, children, ends, length: meta.arity, meta };
}
function range<T>(values: readonly T[], start: number, stop: number, ctx: Context): T[] {
  ctx.budget.allocation?.reserve(1 + stop - start);
  ctx.budget.spend(stop - start);
  return values.slice(start, stop);
}
export function fromValues(values: readonly Data[], ctx: Context): Tree | undefined {
  if (!values.length) return undefined;
  ctx.budget.allocation?.reserve(1 + Math.ceil(values.length / width));
  let level: Tree[] = [];
  for (let i = 0; i < values.length;) {
    const end = i + groupSize(values.length - i);
    level.push(leaf(range(values, i, end, ctx), ctx));
    i = end;
  }
  while (level.length > 1) {
    ctx.budget.allocation?.reserve(1 + Math.ceil(level.length / width));
    const next: Tree[] = [];
    for (let i = 0; i < level.length;) {
      const end = i + groupSize(level.length - i);
      next.push(branch(range(level, i, end, ctx), ctx));
      i = end;
    }
    level = next;
  }
  return level[0];
}
function slot(node: Branch, n: number): number {
  let lo = 0,
    hi = node.ends.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (n < node.ends[mid]!) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}
export function at(node: Tree, n: number, budget: Budget): Data {
  while (node.children) {
    budget.spend();
    const pos = slot(node, n);
    n -= pos ? node.ends[pos - 1]! : 0;
    node = node.children[pos]!;
  }
  budget.spend();
  return node.values[n]!;
}
/** Keep previous metadata intact until the parent accounts for the changed
 * child. Reuse an owned backing array on subsequent edits in the same batch. */
export function replace(node: Tree, n: number, value: Data, ctx: Context): Tree {
  ctx.budget.spend();
  if (!node.children) {
    if (Object.is(node.values[n], value)) return node;
    const values = node.owner === ctx.owner ? node.values : range(node.values, 0, node.length, ctx);
    values[n] = value;
    return leaf(values, ctx);
  }
  const pos = slot(node, n),
    old = node.children[pos]!;
  const child = replace(old, n - (pos ? node.ends[pos - 1]! : 0), value, ctx);
  if (old === child) return node;
  const children = node.owner === ctx.owner ? node.children : range(node.children, 0, node.children.length, ctx);
  children[pos] = child;
  return branch(children, ctx);
}
/** A sliced boundary is an independent root and can shrink by several levels.
 * Join it to the intact middle so an underfull boundary never becomes an internal spine. */
export function cut(node: Tree, start: number, stop: number, ctx: Context): Tree {
  ctx.budget.spend();
  if (start === 0 && stop === node.length) return node;
  if (!node.children) return leaf(range(node.values, start, stop, ctx), ctx);
  const a = slot(node, start),
    b = slot(node, stop - 1);
  const first = node.children[a]!,
    last = node.children[b]!;
  const lo = start - (a ? node.ends[a - 1]! : 0);
  const hi = stop - (b ? node.ends[b - 1]! : 0);
  if (a === b) return cut(first, lo, hi, ctx);
  const left = lo ? cut(first, lo, first.length, ctx) : undefined;
  const right = hi < last.length ? cut(last, 0, hi, ctx) : undefined;
  const begin = left ? a + 1 : a,
    end = right ? b : b + 1;
  const middle = begin === end ? undefined : end - begin === 1 ? node.children[begin] : branch(range(node.children, begin, end, ctx), ctx);
  return concat(concat(left, middle, ctx), right, ctx)!;
}
export function collapse(node: Tree): Tree {
  while (node.children?.length === 1) node = node.children[0]!;
  return node;
}
/** Join the two touching spines, pack their children, and propagate at most
 * two nodes upward. No element outside the touching leaves is copied. */
function join(a: Tree, b: Tree, ctx: Context): Tree[] {
  ctx.budget.spend();
  ctx.budget.allocation?.reserve(3); // Returned one- or two-node group.
  if (!a.children && !b.children) {
    const size = a.length + b.length;
    if (size > width && a.length >= minimum && b.length >= minimum) return [a, b];
    ctx.budget.allocation?.reserve(1 + size);
    ctx.budget.spend(size);
    const values = a.values.concat(b.values);
    if (size <= width) return [leaf(values, ctx)];
    const half = Math.ceil(size / 2);
    return [leaf(range(values, 0, half, ctx), ctx), leaf(range(values, half, size, ctx), ctx)];
  }
  const left = a.children && a.height >= b.height ? a.children : undefined;
  const right = b.children && b.height >= a.height ? b.children : undefined;
  const middle = join(left ? left[left.length - 1]! : a, right ? right[0]! : b, ctx);
  const size = (left ? left.length - 1 : 0) + middle.length + (right ? right.length - 1 : 0);
  ctx.budget.allocation?.reserve(1 + size);
  const all: Tree[] = [];
  if (left) for (let i = 0; i < left.length - 1; i++) all.push(left[i]!);
  for (const item of middle) all.push(item);
  if (right) for (let i = 1; i < right.length; i++) all.push(right[i]!);
  if (all.length <= width) return [branch(all, ctx)];
  const half = Math.ceil(all.length / 2);
  return [branch(range(all, 0, half, ctx), ctx), branch(range(all, half, all.length, ctx), ctx)];
}
export function concat(a: Tree | undefined, b: Tree | undefined, ctx: Context): Tree | undefined {
  if (!a || !b) return a ?? b;
  const nodes = join(a, b, ctx);
  return nodes.length === 1 ? collapse(nodes[0]!) : branch(nodes, ctx);
}
