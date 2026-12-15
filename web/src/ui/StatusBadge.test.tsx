import { MantineProvider } from '@mantine/core';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { I18nProvider } from '../i18n/i18n.tsx';
import { StatusBadge } from './StatusBadge.tsx';

const html = (node: React.ReactNode) =>
  renderToStaticMarkup(
    <MantineProvider>
      <I18nProvider>{node}</I18nProvider>
    </MantineProvider>,
  );

describe('StatusBadge', () => {
  it('shows ok as a circle by default and hides it when quiet', () => {
    const okHtml = html(<StatusBadge status="ok" />);
    expect(okHtml).toContain('mantine-Badge-root');
    expect(okHtml).toContain('data-circle="true"');
    expect(okHtml).toContain('aria-label=');
    expect(html(<StatusBadge status="ok" quietOk />)).not.toContain('mantine-Badge-root');
  });

  it('keeps problems visible when quiet', () => {
    expect(html(<StatusBadge status="critical" quietOk />)).toContain('mantine-Badge-root');
  });
});
