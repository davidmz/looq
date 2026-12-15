import { MantineProvider } from '@mantine/core';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { expect, test } from 'vitest';
import { Layout } from './Layout.tsx';

test('renders DB-IP attribution link in the layout footer', () => {
  const html = renderToStaticMarkup(
    <MantineProvider>
      <MemoryRouter>
        <Layout />
      </MemoryRouter>
    </MantineProvider>,
  );
  expect(html).toContain('href="https://db-ip.com"');
  expect(html).toContain('IP Geolocation by DB-IP');
});
