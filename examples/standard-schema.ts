// Run with: bun examples/standard-schema.ts (or: node examples/standard-schema.ts)
//
// Demonstrates Standard Schema v1 (`~standard`) validation on both applyPatches
// and reconcile:
// - combining per-patch authorization (`authorize`) with whole-state schema checks
// - enforcing cross-field domain invariants atomically before publication
// - preserving vendor validation issues on CowError('SCHEMA')
// - validating incoming server payloads during reconcile while keeping shared references

import assert from 'node:assert/strict';
import { applyPatches, CowError, reconcile, snapshot, type Patch, type StandardSchemaV1 } from '@comfortoflogic/scow';

interface Ledger {
  accounts: { id: string; balance: number }[];
  total: number;
  auditLog: string[];
}

// A minimal, zero-dependency Standard Schema v1 validator.
// Any Standard Schema v1 library (Zod, Valibot, ArkType, etc.) implements the exact
// same `~standard` interface and can be passed directly to `schema` with no adapter.
//
// Requirements for `schema`:
// - must validate synchronously (async validators are rejected with CowError('SCHEMA'))
// - must preserve data without mutating or coercing values (e.g. "12" -> 12 rejects)
const ledgerSchema: StandardSchemaV1<Ledger> = {
  '~standard': {
    version: 1,
    vendor: 'example',
    validate(value) {
      const data = value as Ledger;
      const issues: { message: string; path: (string | number)[] }[] = [];
      let sum = 0;

      for (let i = 0; i < data.accounts.length; i++) {
        const account = data.accounts[i]!;
        if (typeof account.balance !== 'number' || account.balance < 0) {
          issues.push({ message: 'Balance must be a non-negative number', path: ['accounts', i, 'balance'] });
        } else {
          sum += account.balance;
        }
      }

      // Cross-field invariant: individual balances must always sum to `total`.
      if (sum !== data.total) {
        issues.push({ message: `Account sum (${sum}) must equal total (${data.total})`, path: ['total'] });
      }

      return issues.length ? { issues } : { value: data };
    },
  },
};

const base = snapshot<Ledger>({
  accounts: [
    { id: 'checking', balance: 100 },
    { id: 'savings', balance: 250 },
  ],
  total: 350,
  auditLog: ['opened'],
});

// Policy callback checked for every patch before it is applied.
// Must return strictly `true` to approve the operation.
const canEditAccounts = (patch: Patch) => patch.path[0] === 'accounts';

// 1. Valid transfer batch:
// applyPatches runs in strict order:
//   (a) validate & copy the whole batch
//   (b) call `authorize(patch)` for each operation
//   (c) apply all operations to a private draft
//   (d) run `schema` once on the complete candidate snapshot
//   (e) publish only if every step succeeded
const transfer: readonly Patch[] = [
  { op: 'set', path: ['accounts', 0, 'balance'], value: 75 },
  { op: 'set', path: ['accounts', 1, 'balance'], value: 275 },
];
const afterTransfer = applyPatches(base, transfer, {
  authorize: canEditAccounts,
  schema: ledgerSchema,
});
assert.equal(afterTransfer.accounts[0]!.balance, 75);
assert.equal(afterTransfer.accounts[1]!.balance, 275);
assert.equal(afterTransfer.auditLog, base.auditLog);

// 2. Schema failure rolls back the entire batch atomically.
// Here `checking` drops by 25 without an offsetting credit, violating sum === total.
// Vendor issues (including field paths) are preserved on `err.issues`.
const unbalanced: readonly Patch[] = [{ op: 'set', path: ['accounts', 0, 'balance'], value: 50 }];
assert.throws(
  () => applyPatches(afterTransfer, unbalanced, { authorize: canEditAccounts, schema: ledgerSchema }),
  (err: unknown) => err instanceof CowError && err.code === 'SCHEMA' && err.issues?.length === 1,
);
// The base snapshot is completely untouched.
assert.equal(afterTransfer.accounts[0]!.balance, 75);

// 3. Authorization runs before application and schema validation.
// Attempting to modify `auditLog` fails immediately with CowError('AUTHORIZATION').
const tamperAudit: readonly Patch[] = [{ op: 'splice', path: ['auditLog'], index: 0, deleteCount: 1, items: [] }];
assert.throws(
  () => applyPatches(afterTransfer, tamperAudit, { authorize: canEditAccounts, schema: ledgerSchema }),
  (err: unknown) => err instanceof CowError && err.code === 'AUTHORIZATION',
);

// 4. Standard Schema also works with reconcile() when refreshing state from an
// external source (such as an API response). Unchanged branches keep their old
// object identity while the final reconciled state is validated once before return.
const refreshed = reconcile(
  afterTransfer,
  {
    accounts: [
      { id: 'checking', balance: 75 },
      { id: 'savings', balance: 300 },
    ],
    total: 375,
    auditLog: ['opened'],
  },
  { schema: ledgerSchema },
);
assert.equal(refreshed.accounts[0], afterTransfer.accounts[0]);
assert.equal(refreshed.auditLog, afterTransfer.auditLog);
assert.equal(refreshed.total, 375);

// Invalid incoming payloads are rejected atomically with CowError('SCHEMA').
assert.throws(
  () => reconcile(refreshed, { accounts: [{ id: 'checking', balance: -10 }], total: -10, auditLog: [] }, { schema: ledgerSchema }),
  (err: unknown) => err instanceof CowError && err.code === 'SCHEMA',
);

console.log('standard-schema: transfer OK, unbalanced rejected, reconcile validated');
