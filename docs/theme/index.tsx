import './custom.css';
import { Layout as BaseLayout } from '@rspress/core/theme-original';
import type { LayoutProps } from '@rspress/core/theme-original';
import { HomeLayout, INSTALL_PROMPT } from './HomeLayout';

export { HomeLayout, INSTALL_PROMPT };

export function Layout(props: LayoutProps) {
  return <BaseLayout {...props} HomeLayout={HomeLayout} />;
}

export * from '@rspress/core/theme-original';
