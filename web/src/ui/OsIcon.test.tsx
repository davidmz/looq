import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { OsIcon } from './OsIcon.tsx';

test('the known systems get an icon, by any letter case, with the version as its name', () => {
  for (const os of ['linux', 'freebsd', 'windows', 'darwin', 'Windows']) {
    const html = renderToStaticMarkup(<OsIcon os={os} title="Some 1.0" />);
    expect(html).toContain('<svg');
    expect(html).toContain('aria-label="Some 1.0"');
    expect(html).toContain(`data-os="${os.toLowerCase()}"`);
  }
});

test('a distribution gets its own icon, a plain Linux the penguin', () => {
  expect(renderToStaticMarkup(<OsIcon os="linux" title="Debian GNU/Linux 12" />)).toContain(
    'data-os="debian"',
  );
  expect(renderToStaticMarkup(<OsIcon os="linux" title="Homemade" />)).toContain('data-os="linux"');
});

test('an unknown or missing system shows nothing', () => {
  for (const os of ['plan9', '', null, undefined]) {
    expect(renderToStaticMarkup(<OsIcon os={os} />)).toBe('');
  }
});
