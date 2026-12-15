import { MantineProvider } from '@mantine/core';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { Logo } from './Logo.tsx';

test('both logo variants are rendered, the color scheme hides one via CSS', () => {
  const html = renderToStaticMarkup(
    <MantineProvider>
      <Logo />
    </MantineProvider>,
  );
  expect(html).toContain('src="/logo-on-white.svg"');
  expect(html).toContain('src="/logo-on-dark.svg"');
  expect(html).toContain('mantine-light-hidden');
  expect(html).toContain('mantine-dark-hidden');
});

test('the logo keeps its proportions without forcing flex alignment', () => {
  const html = renderToStaticMarkup(
    <MantineProvider>
      <Logo />
    </MantineProvider>,
  );
  expect(html).not.toContain('align-self:flex-start');
  expect(html).toContain('object-fit:contain');
});
