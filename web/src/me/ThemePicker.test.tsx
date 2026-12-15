import { MantineProvider } from '@mantine/core';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { I18nProvider } from '../i18n/i18n.tsx';
import { ThemePicker } from './ThemePicker.tsx';

const html = (scheme: 'auto' | 'light' | 'dark') =>
  renderToStaticMarkup(
    <MantineProvider defaultColorScheme={scheme}>
      <I18nProvider>
        <ThemePicker />
      </I18nProvider>
    </MantineProvider>,
  );

describe('ThemePicker', () => {
  beforeEach(() => localStorage.setItem('looq:locale', 'ru'));
  afterEach(() => localStorage.removeItem('looq:locale'));

  it('offers system, light and dark', () => {
    const out = html('auto');
    for (const label of ['Системная', 'Светлая', 'Тёмная']) expect(out).toContain(label);
  });

  it('selects the current scheme', () => {
    expect(html('dark')).toMatch(/checked=""[^>]*value="dark"/);
    expect(html('auto')).toMatch(/checked=""[^>]*value="auto"/);
  });
});
