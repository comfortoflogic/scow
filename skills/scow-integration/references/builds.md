# Configure the consumer build

## Choose two independent settings

The package condition chooses how newly admitted records are constructed. The compiler plugin lowers eligible recipes at build time. An app can use either setting independently. A Vite client targeting Chrome can use both:

```ts
import { defaultClientConditions, defineConfig } from 'vite';
import { scowCompiler } from '@comfortoflogic/scow/compiler';

export default defineConfig({
  resolve: { conditions: [...defaultClientConditions, 'scow-v8'] },
  plugins: [scowCompiler()],
});
```

Keep the normal conditions for Bun and for a single artifact served to multiple browser engines. Select conditions per deployment target. Continue importing application APIs from `@comfortoflogic/scow`. The public entry and `@comfortoflogic/scow/compiled-runtime` resolve as a pair and share a private store. Hand aliases to individual files in `dist` can split that pair. Both targets have the same types and null-prototype records (frozen when `autoFreeze: true`).

## Prove a recipe compiles

Start with a direct import and an owned root:

```js
import { snapshot, produce } from '@comfortoflogic/scow';

const original = snapshot({ count: 1, keep: { id: 'a' } });
const next = produce(original, (d) => {
  d.count++;
});
console.assert(next.count === 2 && original.count === 1 && next.keep === original.keep);
```

A direct named alias is supported. A call through `cow.produce` uses that engine's runtime path. The transform supports static paths and restricted operations such as literal assignments, delete, standalone increments (`draft.count++` or `draft.count += 1`) and a discarded standalone shift. A captured right-hand expression, a recipe that uses the removed value, an explicit options argument, or unsupported control flow retains the original recipe. Keep the application behavior intact when a recipe cannot compile.

For a host that already provides Oxc, register `scowOxcCompiler(parseSync)` from `@comfortoflogic/scow/compiler` after TypeScript syntax has been removed. Supply the host’s actual `parseSync` function. In the repository, `OXC_PARSER=/absolute/path/to/oxc-parser bun run test` enables the optional end-to-end parser test.

Build a consumer using ordinary package resolution. Inspect the transformed module before minification for a plan and an import from `@comfortoflogic/scow/compiled-runtime`. The emitted update must accept the public snapshot and produce a result recognized by `isSnapshot`. Check the original value and unaffected references. Also exercise one unsupported recipe that increments an external call counter: the counter should advance once. A successful value assertion alone does not establish that the call compiled. If `OWNERSHIP` appears only in a built app, inspect duplicate package installations, resolver conditions and imports from incompatible stores.
