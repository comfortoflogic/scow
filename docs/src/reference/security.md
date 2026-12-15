# Security Model

`@comfortoflogic/scow` enforces strict in-memory state integrity and validates **data-only** mutation patches against prototype pollution, getter/setter execution, draft leakage, cyclic graphs, and unbounded resource growth.

## Trust model

`scow` protects an immutable, engine-owned state graph inside a trusted JavaScript realm. The host realm, language intrinsics, module loader, engine configuration, recipe callbacks, and authorization/schema hooks are trusted code; external data and incoming patch batches are treated as untrusted input at the admission boundary.

For agent-driven or untrusted-client mutations, execute untrusted logic in a separate isolate/worker/process, decode bounded data-only patch messages on the trusted side, validate authorization and schema via `applyPatches`, verify base version externally, and publish only on success.

## Controls

| Concern                            | Control                                                                                                                                                                                                                                                                                                                    |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Public draft metadata              | Private `#states` WeakMap with no symbol or property escape hatch. Package exports expose only the public API.                                                                                                                                                                                                             |
| Reflection leaking base references | Own-property descriptors return the same revocable draft proxies as normal reads; `original()` is intentionally omitted.                                                                                                                                                                                                   |
| Prototype pollution                | Admission, draft writes, and patch paths reject `__proto__`, `constructor`, and `prototype`. Published records have `null` prototypes; patch traversal reads own data only.                                                                                                                                                |
| Mutable built-in internal slots    | Plain `snapshot()` rejects mutable built-ins. `create()` copies native Maps and Sets into read-only views backed by private storage (ordered CHAMP trie, or a private native `Set` behind `SetView` for default-budget V8 Sets up to 256 entries, auto-promoting above 256). Native mutators cannot reach backing storage. |
| Getter/setter execution            | Admission and patch parsing inspect own descriptors via `Object.getOwnPropertyDescriptor` and reject accessors; canonical containers hold data properties only.                                                                                                                                                            |
| Copy-on-write escape               | External inputs are copied on admission, published snapshots are detached (with opt-in deep freezing via `autoFreeze: true`), and every draft proxy is revoked in `finally`.                                                                                                                                               |
| Cycles & DAG amplification         | Active-graph cycle checks run during admission and finalization; DAG occurrence metadata bounds logical node and string-unit amplification.                                                                                                                                                                                |
| Resource & allocation limits       | Configurable `maxDepth`, `maxNodes`, `maxObjectKeys`, `maxArrayLength`, `maxStringLength`, `maxStringUnits`, `maxOperations`, `maxPatches`, and optional cumulative `maxAllocationSlots` (no refund on revert).                                                                                                            |
| Cooperative cancellation           | Signalled calls abort cooperatively and revoke all drafts. Exhausted `LIMIT` errors take precedence over subsequent aborts or callback exceptions.                                                                                                                                                                         |
| Atomic patch replay                | The entire patch batch is admitted and copied before the first `authorize` callback runs; optional synchronous Standard Schema v1 validation runs once on the complete candidate. Any denial or failure rolls back atomically.                                                                                             |
| Immer compat boundary              | `@comfortoflogic/scow/immer` preserves the same admission, key, cycle, and revocation rules; `current(draft)` returns a detached plain copy and `original()` is omitted.                                                                                                                                                   |
| Zero ambient dependencies          | Zero declared runtime dependencies; no `process`, `Buffer`, `require`, filesystem, network, `eval`, or `Function` constructor in runtime source.                                                                                                                                                                           |

## Scope & boundaries

- **Not a JavaScript sandbox:** `scow` does not isolate untrusted code running in the same realm. Because ECMAScript has no portable `isProxy` check, decode untrusted inputs from a wire format (such as JSON) before admission rather than passing arbitrary foreign `Proxy` objects.
- **Null-prototype records:** Published records deliberately omit `Object.prototype` (use `Object.hasOwn(record, key)`). Arrays retain `Array.prototype`.
- **Logical vs OS quotas:** `maxOperations` and `maxAllocationSlots` bound engine work and storage; native JS calls (such as `Reflect.ownKeys`, `Array.prototype.sort`, or `Object.freeze`) cannot be interrupted mid-call. Pair with process/worker CPU and memory limits for untrusted workloads.
- **Transport & versioning:** Patches are an in-memory value protocol with no built-in state version check, signature, or replay protection — enforce version matching, authentication, and idempotency at the application boundary.

## Reporting a vulnerability

If you discover a security issue in `@comfortoflogic/scow`, please report it privately via **GitHub Security Advisories** on the repository rather than opening a public issue. Include a minimal reproduction, affected version, and expected vs actual behavior.
