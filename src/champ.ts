import type { Budget } from './budget.js';

/** Payload keys use native SameValueZero. Admission excludes NaN, so === also
 * handles both signed zeroes and snapshot object identity. Bitmaps describe
 * occupied slots; their population count locates a packed entry or child. */
export interface Leaf<K, V> {
  hash: number;
  key: K;
  value: V;
}
export interface Trie<K, V> {
  owner: object;
  data: number;
  nodes: number;
  leaves: Leaf<K, V>[];
  children: Trie<K, V>[];
}
function rank(bits: number, bit: number): number {
  let n = bits & (bit - 1);
  if (n === 0) return 0;
  n -= (n >>> 1) & 0x55555555;
  n = (n & 0x33333333) + ((n >>> 2) & 0x33333333);
  return Math.imul((n + (n >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24;
}
function editable<K, V>(node: Trie<K, V> | undefined, owner: object, budget: Budget): Trie<K, V> {
  if (node?.owner === owner) return node;
  budget.allocation?.reserve(8 + (node ? node.leaves.length + node.children.length : 0));
  return {
    owner,
    data: node?.data ?? 0,
    nodes: node?.nodes ?? 0,
    leaves: node?.leaves.slice() ?? [],
    children: node?.children.slice() ?? [],
  };
}
export function lookup<K, V>(node: Trie<K, V> | undefined, hash: number, key: K, budget: Budget): V | undefined {
  if (!budget.guarded) {
    let steps = 0;
    for (let shift = 0; node; shift += 5) {
      steps++;
      if (shift >= 32) {
        const leaves = node.leaves;
        for (let i = 0; i < leaves.length; i++) {
          steps++;
          if (leaves[i]!.key === key) {
            budget.spend(steps);
            return leaves[i]!.value;
          }
        }
        budget.spend(steps);
        return undefined;
      }
      const bit = 1 << ((hash >>> shift) & 31);
      if (node.data & bit) {
        const leaf = node.leaves[rank(node.data, bit)]!;
        budget.spend(steps);
        return leaf.key === key ? leaf.value : undefined;
      }
      node = node.nodes & bit ? node.children[rank(node.nodes, bit)] : undefined;
    }
    if (steps) budget.spend(steps);
    return undefined;
  }
  for (let shift = 0; node; shift += 5) {
    budget.spend();
    if (shift >= 32) {
      // Only equal 32-bit hashes reach this bucket. Exact keys decide membership.
      for (const leaf of node.leaves) {
        budget.spend();
        if (leaf.key === key) return leaf.value;
      }
      return undefined;
    }
    const bit = 1 << ((hash >>> shift) & 31);
    if (node.data & bit) {
      const leaf = node.leaves[rank(node.data, bit)]!;
      return leaf.key === key ? leaf.value : undefined;
    }
    node = node.nodes & bit ? node.children[rank(node.nodes, bit)] : undefined;
  }
  return undefined;
}

/** The caller has already established existence for deletion. One token is
 * private to one active edit. Any path shared with an older root is copied
 * before mutation. Terminal full-hash collisions remain bounded by the budget. */
export function editTrie<K, V>(
  original: Trie<K, V> | undefined,
  hash: number,
  key: K,
  value: V | undefined,
  owner: object,
  budget: Budget,
  shift = 0,
): Trie<K, V> | undefined {
  budget.spend();
  const node = editable(original, owner, budget);
  const leaf = (): Leaf<K, V> => {
    budget.allocation?.reserve(4);
    return { hash, key, value: value! };
  };
  if (shift >= 32) {
    const pos = node.leaves.findIndex((item) => {
      budget.spend();
      return item.key === key;
    });
    if (value === undefined) node.leaves.splice(pos, 1);
    else if (pos >= 0) node.leaves[pos] = leaf();
    else {
      budget.allocation?.reserve(1);
      node.leaves.push(leaf());
    }
  } else {
    const bit = 1 << ((hash >>> shift) & 31);
    const di = rank(node.data, bit),
      ni = rank(node.nodes, bit);
    if (node.nodes & bit) {
      const child = editTrie(node.children[ni], hash, key, value, owner, budget, shift + 5);
      if (child && (child.children.length || child.leaves.length > 1)) node.children[ni] = child;
      else {
        node.nodes ^= bit;
        node.children.splice(ni, 1);
        if (child) {
          budget.allocation?.reserve(1);
          node.data |= bit;
          node.leaves.splice(di, 0, child.leaves[0]!);
        }
      }
    } else if (node.data & bit) {
      const prior = node.leaves[di]!;
      if (value === undefined) {
        node.data ^= bit;
        node.leaves.splice(di, 1);
      } else if (prior.key === key) node.leaves[di] = leaf();
      else {
        const first = editTrie(undefined, prior.hash, prior.key, prior.value, owner, budget, shift + 5);
        const child = editTrie(first, hash, key, value, owner, budget, shift + 5)!;
        node.data ^= bit;
        node.nodes |= bit;
        node.leaves.splice(di, 1);
        budget.allocation?.reserve(1);
        node.children.splice(ni, 0, child);
      }
    } else {
      budget.allocation?.reserve(1);
      node.data |= bit;
      node.leaves.splice(di, 0, leaf());
    }
  }
  return node.children.length || node.leaves.length ? node : undefined;
}
