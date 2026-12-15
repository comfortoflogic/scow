import { defineConfig } from 'vite-plus';

// Build the runtime, Immer compat layer, and compiled executor together to share
// the ownership store within each target. Both targets have the same declarations.
const runtimeEntries = ['src/index.ts', 'src/immer.ts', 'src/compiled-runtime.ts'];
// Preserve the existing resolution of external dependency subpaths.
const deps = { resolveDepSubpath: true };

export default defineConfig({
  fmt: {
    singleQuote: true,
    printWidth: 140,
  },
  lint: {
    ignorePatterns: ['dist/**', 'docs/**'],
    options: {
      typeAware: true,
      typeCheck: true,
    },
    rules: {
      // Defensive engine code captures native prototype methods and invokes them via .call().
      'typescript/unbound-method': 'off',
    },
    overrides: [
      {
        files: ['test/**'],
        rules: {
          // Tests deliberately trigger sparse array deletes and proxy get traps / type assertions.
          'typescript/no-array-delete': 'off',
          'typescript/no-meaningless-void-operator': 'off',
        },
      },
    ],
  },
  staged: {
    '*': 'vp check --fix',
  },
  test: {
    include: ['test/**/*.test.mjs', 'tests/**/*.test.ts'],
  },
  run: {
    cache: {
      scripts: true,
      tasks: true,
    },
    tasks: {
      portable: {
        command: 'node --experimental-vm-modules test/portable.mjs',
        dependsOn: ['build'],
      },
      examples: {
        command: [
          'vpx examples/basics.ts',
          'vpx examples/collections.ts',
          'vpx examples/immer-compat.ts',
          'vpx examples/limits-and-cancellation.ts',
          'vpx examples/patches-and-undo.ts',
          'vpx examples/reconcile-and-diff.ts',
          'vpx examples/standard-schema.ts',
        ],
        dependsOn: ['build'],
      },
      verify: {
        command: ['vp check', 'vp test'],
        dependsOn: ['build', 'portable', 'examples'],
      },
    },
  },
  // package.json owns the conditional exports for both runtime entries.
  pack: [
    {
      entry: [...runtimeEntries, 'src/compiler.ts'],
      deps,
      define: { __SCOW_V8__: 'false' },
      dts: true,
      exports: false,
      publint: true,
      attw: { profile: 'esm-only' },
    },
    {
      entry: runtimeEntries,
      outDir: 'dist/v8',
      deps,
      define: { __SCOW_V8__: 'true' },
      dts: false,
      exports: false,
    },
  ],
});
