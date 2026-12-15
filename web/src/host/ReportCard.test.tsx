import { MantineProvider } from '@mantine/core';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Category } from '../api/types.ts';
import { formatTime } from '../i18n/format.ts';
import { I18nProvider } from '../i18n/i18n.tsx';
import { ReportCard } from './ReportCard.tsx';

const checkedAt = 1_795_430_520;
const report = {
  key: 'package_updates',
  plugin: 'apt_updates',
  title: 'Package Updates',
  category: 'system',
  status: 'OK',
  checkedAt,
  stale: false,
  columns: ['Package', 'STATUS'],
  rows: [],
} satisfies Category['reports'][number];

const html = (stale = false) =>
  renderToStaticMarkup(
    <MantineProvider>
      <I18nProvider>
        <ReportCard report={{ ...report, stale }} />
      </I18nProvider>
    </MantineProvider>,
  );

describe('ReportCard', () => {
  beforeEach(() => localStorage.setItem('looq:locale', 'ru'));
  afterEach(() => localStorage.removeItem('looq:locale'));

  it('shows when the report was checked', () => {
    const out = html();
    expect(out).toContain(`Проверено ${formatTime(checkedAt, 'ru')}`);
    expect(out).not.toContain('Данные устарели');
  });

  it('marks an old report next to its check time', () => {
    expect(html(true)).toContain(`Проверено ${formatTime(checkedAt, 'ru')} · Данные устарели`);
  });
});
