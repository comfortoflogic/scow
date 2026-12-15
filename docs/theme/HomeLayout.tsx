import { useState } from 'react';
import { normalizeImagePath } from '@rspress/core/runtime';
import { HomeLayout as BaseHomeLayout, Link, Prompt } from '@rspress/core/theme-original';

export const INSTALL_PROMPT = [
  'Install @comfortoflogic/scow in this project using the project package manager.',
  '- Use `snapshot(initial)` once to admit state and `produce(state, draft => { ... })` for synchronous immutable updates (recipes must return undefined).',
  '- Published records have a null prototype; use `Object.hasOwn(record, key)` instead of `.hasOwnProperty()`.',
  '- `autoFreeze` defaults to `false` in core `@comfortoflogic/scow`; enable `{ autoFreeze: true }` or `createCow({ autoFreeze: true })` where runtime deep freezing is desired.',
  '- For server refreshes, use `reconcile(prev, next, { arrayKeys })` to preserve object identity; for validated patch replay, use `applyPatches(state, patches, { authorize, schema })` with any Standard Schema v1 validator (Zod, Valibot, ArkType).',
  "- If this is a Chrome, Electron, or Node V8 Vite build, add `'scow-v8'` to `resolve.conditions` alongside `defaultClientConditions`.",
  '- If this codebase already uses Immer and wants a drop-in swap, import from `@comfortoflogic/scow/immer` instead.',
].join('\n');

const PACKAGE_MANAGERS = [
  { id: 'npm', label: 'npm', cmd: 'npm install @comfortoflogic/scow' },
  { id: 'pnpm', label: 'pnpm', cmd: 'pnpm add @comfortoflogic/scow' },
  { id: 'yarn', label: 'yarn', cmd: 'yarn add @comfortoflogic/scow' },
  { id: 'bun', label: 'bun', cmd: 'bun add @comfortoflogic/scow' },
  { id: 'vp', label: 'vp', cmd: 'vp add @comfortoflogic/scow' },
] as const;

type CodeTabId = 'core' | 'patches' | 'immer';

interface CodeTab {
  id: CodeTabId;
  label: string;
  caption: string;
  href: string;
  linkText: string;
  raw: string;
  render: () => React.ReactNode;
}

const CODE_TABS: readonly CodeTab[] = [
  {
    id: 'core',
    label: 'Core API',
    caption: 'Untouched branches keep identity; drafts revoke on exit.',
    href: '/guide/getting-started',
    linkText: 'Getting Started',
    raw: `import { snapshot, produce } from '@comfortoflogic/scow';

const base = snapshot({
  accounts: [{ id: 'a', balance: 100 }],
  settings: { currency: 'USD' },
});

const next = produce(base, (draft) => {
  draft.accounts[0]!.balance -= 25;
});

base.accounts[0]!.balance;     // 100
next.accounts[0]!.balance;     // 75
base.settings === next.settings; // true`,
    render: () => (
      <code>
        <span className="scow-tok-kw">import</span> {'{ snapshot, produce } '}
        <span className="scow-tok-kw">from</span> <span className="scow-tok-str">&apos;@comfortoflogic/scow&apos;</span>;{'\n\n'}
        <span className="scow-tok-kw">const</span> base = <span className="scow-tok-fn">snapshot</span>({'{'}
        {'\n  '}accounts: [{'{'} id: <span className="scow-tok-str">&apos;a&apos;</span>, balance: <span className="scow-tok-num">100</span>{' '}
        {'}'}],
        {'\n  '}settings: {'{'} currency: <span className="scow-tok-str">&apos;USD&apos;</span> {'}'},{'\n'}
        {'}'});
        {'\n\n'}
        <span className="scow-tok-kw">const</span> next = <span className="scow-tok-fn">produce</span>(base, (draft) =&gt; {'{'}
        {'\n  '}draft.accounts[<span className="scow-tok-num">0</span>]!.balance -= <span className="scow-tok-num">25</span>;{'\n'}
        {'}'});
        {'\n\n'}
        base.accounts[<span className="scow-tok-num">0</span>]!.balance; <span className="scow-tok-cmt">{'// 100'}</span>
        {'\n'}next.accounts[<span className="scow-tok-num">0</span>]!.balance; <span className="scow-tok-cmt">{'// 75'}</span>
        {'\n'}base.settings === next.settings; <span className="scow-tok-cmt">{'// true'}</span>
      </code>
    ),
  },
  {
    id: 'patches',
    label: 'Validated Patches',
    caption: 'Atomic batch replay with per-op policy and Standard Schema v1.',
    href: '/guide/patches-and-replay',
    linkText: 'Patches & Replay',
    raw: `import { produceWithPatches, applyPatches } from '@comfortoflogic/scow';

const { state, patches, inversePatches } = produceWithPatches(base, (d) => {
  d.accounts[0]!.balance += 40;
});

const verified = applyPatches(base, patches, {
  authorize: (op) => op.path[0] === 'accounts',
  schema: ledgerSchema, // Zod, Valibot, ArkType, or custom
});

const undone = applyPatches(verified, inversePatches);`,
    render: () => (
      <code>
        <span className="scow-tok-kw">import</span> {'{ produceWithPatches, applyPatches } '}
        <span className="scow-tok-kw">from</span> <span className="scow-tok-str">&apos;@comfortoflogic/scow&apos;</span>;{'\n\n'}
        <span className="scow-tok-kw">const</span> {'{ state, patches, inversePatches }'} ={' '}
        <span className="scow-tok-fn">produceWithPatches</span>(base, (d) =&gt; {'{'}
        {'\n  '}d.accounts[<span className="scow-tok-num">0</span>]!.balance += <span className="scow-tok-num">40</span>;{'\n'}
        {'}'});
        {'\n\n'}
        <span className="scow-tok-kw">const</span> verified = <span className="scow-tok-fn">applyPatches</span>(base, patches, {'{'}
        {'\n  '}authorize: (op) =&gt; op.path[<span className="scow-tok-num">0</span>] ==={' '}
        <span className="scow-tok-str">&apos;accounts&apos;</span>,{'\n  '}schema: ledgerSchema,{' '}
        <span className="scow-tok-cmt">{'// Zod, Valibot, ArkType, or custom'}</span>
        {'\n'}
        {'}'});
        {'\n\n'}
        <span className="scow-tok-kw">const</span> undone = <span className="scow-tok-fn">applyPatches</span>(verified, inversePatches);
      </code>
    ),
  },
  {
    id: 'immer',
    label: 'Immer Swap',
    caption: 'Same ownership store as core scow; curried produce and Immer patches.',
    href: '/guide/immer-compat',
    linkText: 'Immer Compatibility',
    raw: `import { produce, produceWithPatches, applyPatches } from '@comfortoflogic/scow/immer';

// Curried reducer for React / Redux
const increment = produce((draft: { count: number }, by: number) => {
  draft.count += by;
});

const [next, patches, inverse] = produceWithPatches({ count: 1 }, (d) => {
  d.count += 5;
});

const restored = applyPatches(next, inverse); // { count: 1 }`,
    render: () => (
      <code>
        <span className="scow-tok-kw">import</span> {'{ produce, produceWithPatches, applyPatches } '}
        <span className="scow-tok-kw">from</span> <span className="scow-tok-str">&apos;@comfortoflogic/scow/immer&apos;</span>;{'\n\n'}
        <span className="scow-tok-cmt">{'// Curried reducer for React / Redux'}</span>
        {'\n'}
        <span className="scow-tok-kw">const</span> increment = <span className="scow-tok-fn">produce</span>((draft: {'{ count: number }'},
        by: number) =&gt; {'{'}
        {'\n  '}draft.count += by;
        {'\n'}
        {'}'});
        {'\n\n'}
        <span className="scow-tok-kw">const</span> [next, patches, inverse] = <span className="scow-tok-fn">produceWithPatches</span>(
        {'{ count: '}
        <span className="scow-tok-num">1</span>
        {' }'}, (d) =&gt; {'{'}
        {'\n  '}d.count += <span className="scow-tok-num">5</span>;{'\n'}
        {'}'});
        {'\n\n'}
        <span className="scow-tok-kw">const</span> restored = <span className="scow-tok-fn">applyPatches</span>(next, inverse);{' '}
        <span className="scow-tok-cmt">{'// { count: 1 }'}</span>
      </code>
    ),
  },
];

interface SpecItem {
  title: string;
  body: string;
  href: string;
  linkText: string;
  icon: React.ReactNode;
}

const SPECS: readonly SpecItem[] = [
  {
    title: 'Zero dependencies, portable ESM',
    body: 'Pure ES2022 ESM with no runtime dependencies and no Node-specific APIs. Verified inside a bare zero-globals VM realm across browsers, Bun, Node 20+, and edge workers.',
    href: '/guide/getting-started',
    linkText: 'Quick start',
    icon: (
      <svg
        width="18"
        height="18"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M12 3 3 7.5 12 12l9-4.5L12 3Z" />
        <path d="M3 12l9 4.5 9-4.5" />
        <path d="M3 16.5 12 21l9-4.5" />
      </svg>
    ),
  },
  {
    title: 'Enforced data boundary',
    body: 'Private WeakMap ownership, null-prototype records, descriptor-only admission, revocable draft proxies, reserved-key rejection, and bounded operation and allocation limits.',
    href: '/reference/security',
    linkText: 'Security model',
    icon: (
      <svg
        width="18"
        height="18"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M12 3 5 6v6c0 4.5 3 7.8 7 9 4-1.2 7-4.5 7-9V6l-7-3Z" />
        <path d="m9 12 2 2 4-4" />
      </svg>
    ),
  },
  {
    title: 'Fast on V8 & JavaScriptCore',
    body: 'Opt-in autoFreeze (off by default in core), a dedicated scow-v8 package condition for V8 fast-property records, and an optional Vite/Oxc build-time recipe compiler.',
    href: '/guide/builds-and-compiler',
    linkText: 'V8 builds & compiler',
    icon: (
      <svg
        width="18"
        height="18"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M13 2 4 14h7l-1 8 9-12h-7l1-8Z" />
      </svg>
    ),
  },
  {
    title: 'Atomic patches & Standard Schema v1',
    body: 'Typed forward and inverse patches with per-operation authorize callbacks and synchronous Standard Schema v1 validation (Zod, Valibot, ArkType, or custom). Denied batches leave the base untouched.',
    href: '/guide/patches-and-replay',
    linkText: 'Patches & replay',
    icon: (
      <svg
        width="18"
        height="18"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <rect x="4" y="4" width="16" height="16" rx="2" />
        <path d="m9 12 2 2 4-4" />
      </svg>
    ),
  },
  {
    title: 'Drop-in Immer subpath',
    body: 'Import @comfortoflogic/scow/immer for curried produce, current(), nothing, Immer patch format, and default autoFreeze — sharing the exact same ownership store as core scow.',
    href: '/guide/immer-compat',
    linkText: 'Immer migration',
    icon: (
      <svg
        width="18"
        height="18"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M7 7h11l-3-3" />
        <path d="M17 17H6l3 3" />
        <path d="M18 7v4" />
        <path d="M6 17v-4" />
      </svg>
    ),
  },
  {
    title: 'Reconcile, diff & collections',
    body: 'Keyed server-refresh reconciliation preserving untouched row identities, structural diff, native Map/Set recipes, plus persistent Map, Set, Vector, and PagedSequence.',
    href: '/guide/reconcile-and-diff',
    linkText: 'Reconcile & collections',
    icon: (
      <svg
        width="18"
        height="18"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <circle cx="6" cy="6" r="2.5" />
        <circle cx="18" cy="6" r="2.5" />
        <circle cx="12" cy="18" r="2.5" />
        <path d="M8 7.5 11 15.5" />
        <path d="M16 7.5 13 15.5" />
      </svg>
    ),
  },
];

type BenchMode = 'frozen' | 'unfrozen';

interface BenchRow {
  runtime: string;
  detail: string;
  vsMutative: string;
  vsMutativeWin: boolean;
  vsImmer: string;
  topWins: string;
  barPct: number;
}

const BENCH_DATA: Record<BenchMode, readonly BenchRow[]> = {
  frozen: [
    {
      runtime: 'JavaScriptCore',
      detail: 'Bun 1.4.5, portable build (19.96 MiB heap)',
      vsMutative: '1.59×',
      vsMutativeWin: true,
      vsImmer: '2.20×',
      topWins: '71 / 85',
      barPct: 84,
    },
    {
      runtime: 'V8',
      detail: 'Node 24.17, scow-v8 condition',
      vsMutative: '1.43×',
      vsMutativeWin: true,
      vsImmer: '2.26×',
      topWins: '57 / 85',
      barPct: 67,
    },
  ],
  unfrozen: [
    {
      runtime: 'JavaScriptCore',
      detail: 'Bun 1.4.5, portable build (15.99 MiB heap)',
      vsMutative: '1.03×',
      vsMutativeWin: true,
      vsImmer: '2.50×',
      topWins: '40 / 85',
      barPct: 58,
    },
    {
      runtime: 'V8',
      detail: 'Node 24.17, scow-v8 condition',
      vsMutative: '0.76×',
      vsMutativeWin: false,
      vsImmer: '2.15×',
      topWins: '29 / 85',
      barPct: 42,
    },
  ],
};

function CopyIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="9" y="9" width="12" height="12" rx="2" />
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.1"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="m5 12 5 5L20 7" />
    </svg>
  );
}

export function HomeLayout(props: Record<string, unknown>) {
  if (import.meta.env.SSG_MD) {
    return <BaseHomeLayout {...props} />;
  }

  const [pmId, setPmId] = useState<(typeof PACKAGE_MANAGERS)[number]['id']>('npm');
  const [installCopied, setInstallCopied] = useState(false);
  const [codeTabId, setCodeTabId] = useState<CodeTabId>('core');
  const [codeCopied, setCodeCopied] = useState(false);
  const [benchMode, setBenchMode] = useState<BenchMode>('frozen');

  const activePm = PACKAGE_MANAGERS.find((p) => p.id === pmId) ?? PACKAGE_MANAGERS[0];
  const activeTab = CODE_TABS.find((t) => t.id === codeTabId) ?? CODE_TABS[0];
  const benchRows = BENCH_DATA[benchMode];
  const iconSrc = normalizeImagePath('/icon.webp');

  const copyText = (text: string, onDone: (v: boolean) => void) => {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      void navigator.clipboard.writeText(text).then(() => {
        onDone(true);
        setTimeout(() => onDone(false), 1800);
      });
    }
  };

  return (
    <main className="scow-home">
      {/* Band 1: Asymmetric Editorial Hero + Live Code Workbench */}
      <section className="scow-hero-band">
        <div className="scow-container">
          <div className="scow-hero-grid">
            <div className="scow-hero-copy">
              <h1 className="scow-hero-title">Copy-on-write state for TypeScript.</h1>

              <p className="scow-hero-lead">
                Zero runtime dependencies, revocable drafts, atomic patches with Standard Schema v1 validation, opt-in deep freezing, and a
                drop-in Immer compatibility layer.
              </p>

              <div className="scow-hero-actions">
                <Link href="/guide/getting-started" className="scow-btn scow-btn-primary">
                  Get Started
                </Link>
                <Link href="/guide/immer-compat" className="scow-btn scow-btn-secondary">
                  Immer Migration
                </Link>
                <Link href="/reference/api" className="scow-btn scow-btn-secondary">
                  API Reference
                </Link>
              </div>

              <div className="scow-install">
                <div className="scow-install-tabs">
                  <div className="scow-install-pms" role="tablist" aria-label="Package manager">
                    {PACKAGE_MANAGERS.map((pm) => (
                      <button
                        key={pm.id}
                        type="button"
                        role="tab"
                        aria-selected={pm.id === activePm.id}
                        className="scow-pm-tab"
                        onClick={() => {
                          setPmId(pm.id);
                          setInstallCopied(false);
                        }}
                      >
                        {pm.label}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    className="scow-copy-btn"
                    data-copied={installCopied}
                    onClick={() => copyText(activePm.cmd, setInstallCopied)}
                    aria-label="Copy install command"
                  >
                    {installCopied ? <CheckIcon /> : <CopyIcon />}
                    <span>{installCopied ? 'Copied' : 'Copy'}</span>
                  </button>
                </div>
                <div className="scow-install-row">
                  <pre className="scow-install-cmd">
                    <span className="scow-install-prefix">$</span>
                    {activePm.cmd}
                  </pre>
                </div>
              </div>

              <ul className="scow-facts">
                <li>
                  <span className="scow-fact-dot" aria-hidden="true" />
                  <span>0 runtime deps</span>
                </li>
                <li>
                  <span className="scow-fact-dot" aria-hidden="true" />
                  <span>Portable ES2022 ESM</span>
                </li>
                <li>
                  <span className="scow-fact-dot" aria-hidden="true" />
                  <span>Null-prototype isolation</span>
                </li>
                <li>
                  <span className="scow-fact-dot" aria-hidden="true" />
                  <span>MIT Licensed</span>
                </li>
              </ul>
            </div>

            <div className="scow-workbench">
              <div className="scow-workbench-bar">
                <div className="scow-workbench-tabs" role="tablist" aria-label="Code examples">
                  {CODE_TABS.map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={tab.id === activeTab.id}
                      className="scow-tab"
                      onClick={() => {
                        setCodeTabId(tab.id);
                        setCodeCopied(false);
                      }}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  className="scow-copy-btn"
                  data-copied={codeCopied}
                  onClick={() => copyText(activeTab.raw, setCodeCopied)}
                  aria-label={`Copy ${activeTab.label} example`}
                >
                  {codeCopied ? <CheckIcon /> : <CopyIcon />}
                  <span>{codeCopied ? 'Copied' : 'Copy'}</span>
                </button>
              </div>

              <pre className="scow-workbench-code">{activeTab.render()}</pre>

              <div className="scow-workbench-foot">
                <span>{activeTab.caption}</span>
                <Link href={activeTab.href}>{activeTab.linkText}</Link>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Band 2: Architectural Specification Matrix */}
      <section className="scow-section">
        <div className="scow-container">
          <div className="scow-section-head">
            <div>
              <h2 className="scow-section-title">Built for strict state boundaries</h2>
              <p className="scow-section-desc">
                Every mutation stays isolated behind private ownership checks, descriptor-only admission, and revocable drafts — without
                requiring external runtime dependencies.
              </p>
            </div>
            <Link href="/reference/design" className="scow-section-link">
              Read design &amp; architecture
            </Link>
          </div>

          <div className="scow-spec-matrix">
            {SPECS.map((spec) => (
              <article key={spec.title} className="scow-spec-cell">
                <div className="scow-spec-icon">{spec.icon}</div>
                <h3 className="scow-spec-title">{spec.title}</h3>
                <p className="scow-spec-body">{spec.body}</p>
                <Link href={spec.href} className="scow-spec-link">
                  {spec.linkText}
                </Link>
              </article>
            ))}
          </div>
        </div>
      </section>

      {/* Band 3: Measured 85-Scenario Benchmark Summary */}
      <section className="scow-section scow-bench-section">
        <div className="scow-container">
          <div className="scow-bench-grid">
            <div>
              <h2 className="scow-section-title">Measured across 85 upstream scenarios</h2>
              <p className="scow-section-desc">
                Steady-state like-for-like benchmarks against Mutative 2.0.2 and Immer 11.2.14 on Node 24 (V8) and Bun 1.4.5
                (JavaScriptCore), covering both frozen and unfrozen modes.
              </p>
              <div className="scow-bench-note">
                <strong>Transparent trade-offs:</strong> with <code>autoFreeze: true</code>, scow leads on both runtimes (1.43×–1.59× vs
                Mutative, 2.20×–2.26× vs Immer). On unfrozen V8, scow trails Mutative where Mutative skips security admission or
                null-prototype isolation.
              </div>
              <Link href="/reference/benchmarks" className="scow-section-link">
                Explore full benchmark breakdown &amp; explainers
              </Link>
            </div>

            <div className="scow-bench-panel">
              <div className="scow-bench-header">
                <span className="scow-bench-label">Geometric mean speedup (higher favors scow)</span>
                <div className="scow-install-pms" role="tablist" aria-label="Benchmark freeze mode">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={benchMode === 'frozen'}
                    className="scow-pm-tab"
                    onClick={() => setBenchMode('frozen')}
                  >
                    Frozen
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={benchMode === 'unfrozen'}
                    className="scow-pm-tab"
                    onClick={() => setBenchMode('unfrozen')}
                  >
                    Unfrozen
                  </button>
                </div>
              </div>

              <div className="scow-bench-scroll">
                <table className="scow-bench-table">
                  <thead>
                    <tr>
                      <th>Runtime</th>
                      <th>vs Mutative</th>
                      <th>vs Immer</th>
                      <th>#1 of 85</th>
                      <th className="scow-bar-col" aria-label="Win share" />
                    </tr>
                  </thead>
                  <tbody>
                    {benchRows.map((row) => (
                      <tr key={row.runtime}>
                        <td>
                          <span className="scow-bench-engine">{row.runtime}</span>
                          <span className="scow-bench-sub">{row.detail}</span>
                        </td>
                        <td className={row.vsMutativeWin ? 'scow-bench-win' : 'scow-bench-num'}>{row.vsMutative}</td>
                        <td className="scow-bench-win">{row.vsImmer}</td>
                        <td className="scow-bench-num">{row.topWins}</td>
                        <td className="scow-bar-col">
                          <div className="scow-bar-track">
                            <div className="scow-bar-fill" style={{ width: `${row.barPct}%` }} />
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Band 4: One-click AI coding agent prompt */}
      <section className="scow-agent-section">
        <div className="scow-container">
          <div className="scow-agent-head">
            <h2 className="scow-section-title">Install with your coding agent</h2>
            <p className="scow-section-desc">
              Copy a compact context prompt covering ownership rules, null-prototype records, patch validation, and the optional Immer
              migration subpath.
            </p>
          </div>
          <Prompt
            title="Copy install prompt for @comfortoflogic/scow"
            description="Paste into Claude Code, Codex, Cursor, or Copilot"
            prompt={INSTALL_PROMPT}
          />
        </div>
      </section>

      {/* Footer */}
      <footer className="scow-footer">
        <div className="scow-container">
          <div className="scow-footer-inner">
            <div className="scow-footer-brand">
              <img src={iconSrc} alt="" width={24} height={24} />
              <span>@comfortoflogic/scow</span>
            </div>
            <nav className="scow-footer-links" aria-label="Footer">
              <Link href="/guide/getting-started">Guide</Link>
              <Link href="/guide/immer-compat">Immer Compat</Link>
              <Link href="/reference/benchmarks">Benchmarks</Link>
              <Link href="/reference/security">Security</Link>
              <Link href="/reference/api">API</Link>
              <a href="https://github.com/comfortoflogic/scow" target="_blank" rel="noreferrer">
                GitHub
              </a>
            </nav>
            <span>MIT Licensed</span>
          </div>
        </div>
      </footer>
    </main>
  );
}
