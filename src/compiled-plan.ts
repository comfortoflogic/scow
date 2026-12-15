import { Budget, isObject, own, safeKey } from './data.js';
import { defaultStore } from './default-store.js';
import { CowError } from './types.js';
import type { Instruction, Plan, Step } from './compiled-runtime.js';
import { groupFields, type FieldGroup } from './compiled-fields.js';

const plans = new WeakSet<object>();
const groups = new WeakMap<object, FieldGroup>();
export function getGroup(op: Step): FieldGroup | undefined {
  return groups.get(op);
}
export function isPlan(plan: Plan): boolean {
  return plans.has(plan);
}

/** Called once per compiled site. Copy and freeze the instructions before
 * checking their fields so even a direct caller cannot change a proven path or
 * operand between validation and execution. Only registered plans execute. */
export function preparePlan(input: Plan): Plan {
  const limits = defaultStore.limits;
  const budget = new Budget(limits);
  const plan = defaultStore.importRoot(input, budget) as Plan;
  const path = (p: unknown): void => {
    if (!Array.isArray(p) || p.length > limits.maxDepth + 1) throw new CowError('TYPE', 'Invalid compiled path');
    for (const key of p) {
      if (typeof key !== 'string') throw new CowError('TYPE', 'Invalid compiled path key');
      safeKey(key, limits);
    }
  };
  const instruction = (op: Instruction): void => {
    if (!isObject(op) || Array.isArray(op) || !['set', 'delete', 'push', 'pop', 'increment', 'shift'].includes(op.op))
      throw new CowError('TYPE', 'Invalid compiled operation');
    path(op.path);
    if ((op.op === 'set' || op.op === 'delete' || op.op === 'increment') && !op.path.length)
      throw new CowError('TYPE', 'Expected a field path');
    if (op.op === 'increment' && own(op, 'value')) throw new CowError('TYPE', 'Unexpected increment operand');
    if (op.op === 'shift' && (own(op, 'value') || own(plan, 'test') || own(plan, 'no')))
      throw new CowError('TYPE', 'Expected a standalone shift without operands');
    if ((op.op === 'set' || op.op === 'push') && (!own(op, 'value') || isObject(op.value)))
      throw new CowError('TYPE', 'Expected a scalar operand');
  };
  if (Array.isArray(plan)) throw new CowError('TYPE', 'Expected a compiled plan record');
  const step = (op: Step): void => {
    if (op?.op !== 'batch') return instruction(op);
    if (!Array.isArray(op.writes) || !op.writes.length) throw new CowError('TYPE', 'Expected compiled field writes');
    for (const w of op.writes) {
      instruction(w);
      if (w.op !== 'set') throw new CowError('TYPE', 'Expected compiled field assignment');
    }
    const group = groupFields(op.writes);
    if (group) groups.set(op, group);
  };
  step(plan.yes);
  if (plan.no !== undefined) step(plan.no);
  if (plan.test !== undefined) path(plan.test);
  plans.add(plan);
  return plan;
}
