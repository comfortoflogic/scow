import { CowError } from './types.js';
import { Budget } from './budget.js';
import type { Limits, Scalar } from './types.js';
export interface Meta {
  collections?: number;
  nodes: number;
  depth: number;
  units: number;
  arity: number;
}
const ZERO_SCALAR_META: Meta = Object.freeze({ nodes: 1, depth: 0, units: 0, arity: 0 });
function checkScalar(value: unknown, budget: Budget): asserts value is Scalar {
  const limits = budget.limits;
  if (value === null || value === undefined || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) {
    return;
  }
  if (typeof value === 'string') {
    if (value.length > limits.maxStringLength || value.length > limits.maxStringUnits) throw new CowError('LIMIT', 'String too long');
    budget.allocation?.reserve(5);
    return;
  }
  throw new CowError('TYPE', 'Unsupported value type');
}
/** Admission needs only the validated value. Preserve the logical visit and
 * string allocation charges even when the caller can discard size information. */
export function importScalar(value: unknown, budget: Budget): Scalar {
  budget.spend();
  checkScalar(value, budget);
  return value;
}
export function scalarMeta(value: unknown, budget: Budget): Meta {
  checkScalar(value, budget);
  return typeof value === 'string' ? { nodes: 1, depth: 0, units: value.length, arity: 0 } : ZERO_SCALAR_META;
}
export function addMeta(total: Meta, child: Meta, keyUnits: number, limits: Readonly<Limits>): void {
  total.nodes += child.nodes;
  if (child.collections) total.collections = (total.collections ?? 0) + child.collections;
  total.depth = Math.max(total.depth, child.depth + 1);
  total.units += child.units + keyUnits;
  if (total.nodes > limits.maxNodes || total.depth > limits.maxDepth || total.units > limits.maxStringUnits)
    throw new CowError('LIMIT', 'Snapshot size/depth limit exceeded');
}
export function emptyMeta(budget: Budget): Meta {
  budget.allocation?.reserve(5);
  return { nodes: 1, depth: 1, units: 0, arity: 0 };
}

/** Validate and account for any scalar child in one step without allocating a
 * temporary Meta record. Preserves visit work and string allocation charges. */
export function addScalarField(value: unknown, parent: Meta, keyUnits: number, budget: Budget): Scalar {
  budget.spend();
  checkScalar(value, budget);
  const limits = budget.limits;
  parent.nodes += 1;
  parent.units += (typeof value === 'string' ? value.length : 0) + keyUnits;
  if (parent.nodes > limits.maxNodes || parent.units > limits.maxStringUnits)
    throw new CowError('LIMIT', 'Snapshot size/depth limit exceeded');
  return value;
}
