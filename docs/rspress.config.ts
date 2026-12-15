import { defineConfig } from '@rspress/core';

export default defineConfig({
  root: 'src',
  base: process.env.DOCS_BASE ?? '/',
  title: 'scow',
  description: 'Dependency-free, security-oriented copy-on-write updates for immutable TypeScript state.',
  icon: '/icon.webp',
  logo: {
    dark: '/logo-dark.webp',
    light: '/logo-light.webp',
    width: 112,
    height: 28,
  },
  llms: true,
  themeConfig: {
    socialLinks: [
      {
        icon: 'github',
        mode: 'link',
        content: 'https://github.com/comfortoflogic/scow',
      },
    ],
    nav: [
      { text: 'Guide', link: '/guide/getting-started', activeMatch: '^/guide/' },
      { text: 'Benchmarks', link: '/reference/benchmarks', activeMatch: '^/reference/benchmarks' },
      { text: 'Reference', link: '/reference/api', activeMatch: '^/reference/(?!benchmarks)' },
    ],
    sidebar: {
      '/guide/': [
        {
          text: 'Guide',
          items: [
            { text: 'Getting Started', link: '/guide/getting-started' },
            { text: 'Patches, Replay & Standard Schema', link: '/guide/patches-and-replay' },
            { text: 'Reconcile & Diff', link: '/guide/reconcile-and-diff' },
            { text: 'Collections & Vectors', link: '/guide/collections' },
            { text: 'Immer Compatibility', link: '/guide/immer-compat' },
            { text: 'V8 Builds & Recipe Compiler', link: '/guide/builds-and-compiler' },
            { text: 'Resource Limits & Cancellation', link: '/guide/limits-and-cancellation' },
          ],
        },
      ],
      '/reference/': [
        {
          text: 'Reference',
          items: [
            { text: 'API Reference', link: '/reference/api' },
            { text: 'Benchmarks', link: '/reference/benchmarks' },
            { text: 'Security Model', link: '/reference/security' },
            { text: 'Design & Architecture', link: '/reference/design' },
          ],
        },
      ],
    },
    footer: {
      message: 'MIT License, @comfortoflogic/scow',
    },
  },
});
