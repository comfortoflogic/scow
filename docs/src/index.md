---
pageType: home

hero:
  name: Copy-on-write state for TypeScript
  text: Built for TypeScript, security, and speed
  tagline: Zero runtime dependencies, revocable drafts, Standard Schema v1 validation, opt-in deep freezing, and a drop-in Immer compatibility layer.
  image:
    src: /hero.webp
    alt: scow logo
  actions:
    - theme: brand
      text: Get Started
      link: /guide/getting-started
    - theme: alt
      text: Immer Migration
      link: /guide/immer-compat
    - theme: alt
      text: Benchmarks
      link: /reference/benchmarks
    - theme: alt
      text: API Reference
      link: /reference/api

features:
  - title: Zero Dependencies and Portable ESM
    details: Pure ES2022 ESM with zero runtime dependencies and no Node-specific APIs. Runs identically in browsers, Bun, Node 20+, Deno, and edge workers.
  - title: Enforced Data Boundary
    details: Private WeakMap ownership, null-prototype records, descriptor-only admission, revocable draft proxies, reserved-key rejection, and bounded resource limits.
  - title: Fast on V8 and JavaScriptCore
    details: Opt-in autoFreeze (defaults to false in core), dedicated scow-v8 package condition, optional build-time recipe compiler, and structural sharing across versions.
  - title: Atomic Patches and Standard Schema v1
    details: Typed forward/inverse patches with per-operation authorization callbacks and synchronous Standard Schema v1 validation (Zod, Valibot, ArkType, or custom).
  - title: Drop-In Immer Compatibility
    details: Optional @comfortoflogic/scow/immer subpath with curried produce, current(), nothing, Immer patch format, and shared ownership with core scow.
  - title: Reconcile, Diff, and Persistent Collections
    details: Keyed server-refresh reconciliation preserving untouched references, structural diff, native Map/Set recipes, plus persistent Map, Set, Vector, and PagedSequence.
---
