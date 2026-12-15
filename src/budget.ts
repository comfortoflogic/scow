import { CowError } from './types.js';
import type { Limits, OperationOptions } from './types.js';
const NUMERIC_LIMITS = [
  'maxNodes',
  'maxDepth',
  'maxObjectKeys',
  'maxArrayLength',
  'maxStringLength',
  'maxStringUnits',
  'maxOperations',
  'maxPatches',
] as const;

export const DEFAULT_LIMITS: Readonly<Limits> = Object.freeze({
  maxNodes: 1_000_000,
  maxDepth: 128,
  maxObjectKeys: 100_000,
  maxArrayLength: 100_000,
  maxStringLength: 1_000_000,
  maxStringUnits: 16_000_000,
  maxOperations: 10_000_000,
  maxPatches: 50_000,
  autoFreeze: false,
});
// Recursion is intentionally capped independently of caller configuration.
export function getLimits(overrides: Partial<Limits> = {}): Readonly<Limits> {
  const result = { ...DEFAULT_LIMITS, ...overrides };
  for (const key of NUMERIC_LIMITS) {
    const n = result[key];
    if (!Number.isSafeInteger(n) || n < 1) throw new CowError('LIMIT', `Invalid limit: ${key}`);
  }
  const slots = result.maxAllocationSlots;
  if (slots !== undefined && (!Number.isSafeInteger(slots) || slots < 1)) throw new CowError('LIMIT', 'Invalid limit: maxAllocationSlots');
  const freeze = overrides.autoFreeze;
  if (freeze !== undefined && typeof freeze !== 'boolean') throw new CowError('TYPE', 'Invalid option: autoFreeze');
  result.autoFreeze = freeze ?? false;
  if (result.maxDepth > 256 || result.maxArrayLength > 0xffff_fffe)
    throw new CowError('LIMIT', 'Depth or array length exceeds implementation cap');
  return Object.freeze(result);
}
export function resolveAutoFreeze(limits: Readonly<Limits>, override: OperationOptions['autoFreeze']): boolean {
  if (override !== undefined && typeof override !== 'boolean') throw new CowError('TYPE', 'Invalid option: autoFreeze');
  return override ?? limits.autoFreeze === true;
}
/** Only explicitly joined phases share this counter. Reentrant public calls start fresh. */
export class Allocation {
  constructor(private remaining: number) {
    this.remaining--;
  } // Count the allocation counter itself.
  ensure(slots: number): void {
    if (slots > this.remaining) {
      this.remaining = -1; // Even a zero-slot commit check now fails.
      throw new CowError('LIMIT', 'Allocation budget exhausted');
    }
  }
  reserve(slots: number): void {
    this.ensure(slots);
    this.remaining -= slots;
  }
}
/** A structural signal also works in a host without a global AbortController. */
function isCancelled(signal: OperationOptions['signal']): boolean {
  if (signal === undefined) return false;
  const aborted = signal?.aborted;
  if (typeof aborted !== 'boolean') throw new CowError('TYPE', 'Expected a cancellation signal');
  return aborted;
}
export function checkSignal(signal: OperationOptions['signal']): void {
  if (isCancelled(signal)) throw new CowError('CANCELLED', 'Operation cancelled');
}
export class Budget {
  private remaining: number;
  private cancelled = false;
  readonly guarded: boolean;
  readonly autoFreeze: boolean;
  constructor(
    readonly limits: Readonly<Limits>,
    readonly signal?: OperationOptions['signal'],
    readonly allocation = limits.maxAllocationSlots === undefined ? undefined : new Allocation(limits.maxAllocationSlots),
    autoFreeze?: OperationOptions['autoFreeze'],
  ) {
    if (signal !== undefined) checkSignal(signal);
    this.autoFreeze = resolveAutoFreeze(limits, autoFreeze);
    allocation?.reserve(1); // Each work phase creates one budget object.
    this.remaining = limits.maxOperations;
    this.guarded = signal !== undefined || allocation !== undefined;
  }
  /** Preserve an exhausted resource's error even when a callback aborts or throws later. */
  check(): void {
    this.allocation?.ensure(0);
    if (this.remaining < 0) throw new CowError('LIMIT', 'Operation budget exhausted');
    // Latch the observation so even a structural signal cannot restore this call.
    if (this.cancelled || isCancelled(this.signal)) {
      this.cancelled = true;
      throw new CowError('CANCELLED', 'Operation cancelled');
    }
  }
  spend(n = 1): void {
    if (this.guarded) this.check();
    if ((this.remaining -= n) < 0) throw new CowError('LIMIT', 'Operation budget exhausted');
  }
  /** A native search can run only if even a miss fits within the remaining work. */
  covers(n: number): boolean {
    return this.remaining >= n;
  }
  nextPhase(): Budget {
    this.check();
    return new Budget(this.limits, this.signal, this.allocation, this.autoFreeze);
  }
}
