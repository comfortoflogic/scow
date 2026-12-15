# V8 Builds & Recipe Compiler

## Chrome / Node V8 build condition (`scow-v8`)

JavaScript engines optimize null-prototype objects and small `Set` cloning differently. For applications targeting Chrome, Electron, or Node.js (V8), add the `scow-v8` condition to your bundler's resolver conditions while continuing to import from `@comfortoflogic/scow` as usual:

```ts
// vite.config.ts
import { defaultClientConditions, defineConfig } from 'vite';

export default defineConfig({
  resolve: {
    conditions: [...defaultClientConditions, 'scow-v8'],
  },
});
```

- The condition selects the V8-tuned public API, Immer compat entry, and compiled executor **together** so all three share one default ownership store.
- Leave the condition unset for Bun (JavaScriptCore) or a single bundle served across multiple browser engines.

## Build-time recipe compiler

Register `scowCompiler()` from `@comfortoflogic/scow/compiler` in Vite or Rollup to compile eligible direct calls to `produce(state, draft => { ... })` into zero-proxy updates:

```ts
import { scowCompiler } from '@comfortoflogic/scow/compiler';

export default {
  plugins: [scowCompiler()],
};
```

### Supported compiled forms

- Assigning one or more scalar literals to static paths (`d.user.name = 'Ada'`)
- Deleting a record field (`delete d.user.obsolete`)
- Incrementing a numeric field or array slot with standalone `++` or `+= 1`
- Pushing one scalar literal (`d.rows.push(2)`) or popping (`d.rows.pop()`)
- Standalone array shift discarding the removed item (`d.rows.shift()`)
- Selecting one supported operation per branch of a field-truthiness test (`if (d.active) ... else ...`)

Unsupported recipes, shadowed bindings, captured expressions, or calls with explicit options stay on the ordinary draft path. A runtime shape mismatch transparently falls back to the original recipe once under the same operation budget.

### Using an Oxc build host

If your toolchain already parses with `oxc-parser`, pass `parseSync` to `scowOxcCompiler` after TypeScript syntax removal:

```ts
import { parseSync } from 'oxc-parser';
import { scowOxcCompiler } from '@comfortoflogic/scow/compiler';

export default {
  plugins: [scowOxcCompiler(parseSync)],
};
```
