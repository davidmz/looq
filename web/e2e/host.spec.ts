import { expect, test } from '@playwright/test';
import { addHost, backfill, createAdmin, nowSec, sendMetrics, uniq } from './hub.ts';
import { login } from './ui.ts';

const cpu = (user: number, system: number) =>
  `@plugin cpu\ngraph cpu\ntitle CPU usage\nvlabel percent\ncategory system\nstack yes\n` +
  `user.label User\nuser.value ${user}\nsystem.label System\nsystem.value ${system}\n`;

const GIB15 = 1_610_612_736;
const disk = (used: number) =>
  `@plugin disk\ngraph disk_root\ntitle Disk /\nvlabel bytes\ncategory disk\nbase 1024\n` +
  `used.label Used\nused.value ${used}\nused.critical >1000000000\n`;

/** A host with 30 measurements of a stacked CPU graph (a hole of 4 makes 26 points and one gap marker) and a critical disk graph. */
async function seeded() {
  const admin = await createAdmin();
  const name = uniq('web');
  const host = addHost(name);
  await backfill(
    host.token,
    { count: 30, skip: (i) => i >= 10 && i < 14 },
    (i) => cpu(10, 20) + disk(i < 29 ? 500_000_000 : GIB15),
  );
  return { admin, name, host };
}

test('host page: categories with status, charts with formatted values and alert bands', async ({
  page,
}) => {
  const { admin, name, host } = await seeded();
  await login(page, admin, `/hosts/${host.id}`);
  await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible();

  // categories: system, disk first, then the rest
  await expect(page.getByRole('group', { name: 'Категории' }).getByRole('button')).toHaveText([
    'system',
    'disk',
  ]);
  const system = page.getByRole('button', { name: /^system, / });
  const diskButton = page.getByRole('button', { name: /^disk, / });
  await expect(system).toBeVisible();
  await expect(diskButton).toHaveAccessibleName(/авария/);

  await system.click();
  // a stacked graph shows each field's own value, not the cumulative sum
  const cpuCard = page.locator('[data-graph="cpu"]');
  await expect(cpuCard.getByRole('heading', { name: 'CPU usage' })).toBeVisible();
  await expect(cpuCard.getByTestId('legend')).toContainText('User 10');
  await expect(cpuCard.getByTestId('legend')).toContainText('System 20');
  await expect(cpuCard.getByText('percent')).toBeVisible();
  await expect(cpuCard.locator('canvas').first()).toBeVisible();

  await diskButton.click();
  await expect(page).toHaveURL(/c=disk/);
  const diskCard = page.locator('[data-graph="disk_root"]');
  await expect(diskCard.getByTestId('legend')).toContainText('Used 1,5Gi');
  await expect(diskCard.getByText('bytes')).toBeVisible();
  // the critical interval is drawn as a band
  await expect(diskCard.getByTestId('chart')).toHaveAttribute('data-bands', '1', {
    timeout: 30_000,
  });
  await expect(cpuCard).toHaveCount(0);
});

test('host page shows short reports in full in report-only categories', async ({
  page,
}, testInfo) => {
  const admin = await createAdmin();
  const host = addHost('app-01');
  const ts = nowSec();
  await page.emulateMedia({ colorScheme: 'light' });
  await sendMetrics(
    host.token,
    `@ts ${ts - 120}\n@plugin updates\nreport packages\ntitle Обновления пакетов\n` +
      'category packages\ncols Пакет\tSTATUS\tУстановлено\tДоступно\n' +
      'row nginx\tOK\t1.26.1\t1.26.2\nrow curl\tWARN\t8.10.0\t8.10.1\n' +
      'row openssl\tCRIT\t3.0.13\t3.0.16\n' +
      `@ts ${ts}\n${cpu(10, 20)}`,
  );
  await login(page, admin, `/hosts/${host.id}?c=packages`);
  await expect(page.getByRole('button', { name: /^packages, / })).toHaveAccessibleName(/авария/);
  const heading = page.getByRole('heading', { name: /Обновления пакетов/ });
  await expect(heading).toHaveText('Обновления пакетов · 3');
  await expect(page.getByText(/Проверено .* · Данные устарели/)).toBeVisible();
  const reportMarker = heading.getByRole('img', { name: 'авария' });
  const table = page.getByRole('table', { name: 'Обновления пакетов' });
  await expect(reportMarker).toBeVisible();
  await expect(table).toBeVisible();
  await expect(table.locator('tbody tr')).toHaveCount(3);
  await expect(page.getByRole('button', { name: /Показать остальные строки/ })).toHaveCount(0);
  await expect(table.getByRole('columnheader')).toHaveText(['Пакет', 'Установлено', 'Доступно']);
  await expect(table.getByRole('row').nth(2).getByRole('cell')).toHaveText([
    'curl',
    '8.10.0',
    '8.10.1',
  ]);
  await expect(page.getByRole('radiogroup', { name: 'Период' })).toHaveCount(0);
  const states = [
    ['в порядке', 'green'],
    ['предупреждение', 'yellow'],
    ['авария', 'red'],
  ] as const;
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await expect(page.locator('html')).toHaveAttribute('data-mantine-color-scheme', scheme);
    for (const [index, [label, color]] of states.entries()) {
      const row = table.getByRole('row').nth(index + 1);
      const marker = row.getByRole('cell').first().getByRole('img', { name: label });
      // Resolve the same theme tokens in the browser to compare computed colors.
      const colors = await row.evaluate((element, color) => {
        const probe = document.createElement('span');
        probe.style.color = `var(--mantine-color-${color}-filled)`;
        probe.style.backgroundColor =
          color === 'green'
            ? 'transparent'
            : `color-mix(in srgb, var(--mantine-color-${color}-filled) 18%, transparent)`;
        element.firstElementChild?.appendChild(probe);
        const computed = getComputedStyle(probe);
        const result = { marker: computed.color, row: computed.backgroundColor };
        probe.remove();
        return result;
      }, color);
      await expect(marker).toHaveCSS('background-color', colors.marker);
      await expect(row).toHaveCSS('background-color', colors.row);
      if (color === 'red') await expect(reportMarker).toHaveCSS('background-color', colors.marker);
    }
    await page.screenshot({ path: testInfo.outputPath(`report-${scheme}.png`), fullPage: true });
  }
});

test('long report previews keep the first ten rows and every warning or critical row', async ({
  page,
}, testInfo) => {
  const admin = await createAdmin();
  const host = addHost('app-02');
  const all = Array.from({ length: 14 }, (_, index) => `Пакет ${index + 1}`);
  const rows = all.map((name, index) => {
    const status = index === 11 ? 'WARN' : index === 13 ? 'CRIT' : 'OK';
    return `row ${name}\t${status}\n`;
  });
  await sendMetrics(
    host.token,
    `@ts ${nowSec()}\n@plugin updates\nreport packages\ntitle Обновления пакетов\ncols Пакет\tSTATUS\n` +
      rows.join(''),
  );
  await page.emulateMedia({ colorScheme: 'light' });
  await login(page, admin, `/hosts/${host.id}`);
  await expect(page.getByRole('heading', { name: /Обновления пакетов/ })).toHaveText(
    'Обновления пакетов · 14',
  );
  const table = page.getByRole('table', { name: 'Обновления пакетов' });
  const cells = table.getByRole('cell');
  const preview = [...all.slice(0, 10), 'Пакет 12', 'Пакет 14'];
  const more = page.getByRole('button', { name: 'Показать остальные строки (2)' });
  await expect(cells).toHaveText(preview);
  await expect(more).toHaveAttribute('aria-expanded', 'false');
  await expect(more).toHaveAttribute('aria-controls', (await table.getAttribute('id')) ?? '');
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await expect(page.locator('html')).toHaveAttribute('data-mantine-color-scheme', scheme);
    await page.screenshot({
      path: testInfo.outputPath(`report-preview-${scheme}.png`),
      fullPage: true,
    });
  }
  await more.click();
  await expect(cells).toHaveText(all);
  const less = page.getByRole('button', { name: 'Показать меньше строк' });
  await expect(less).toHaveAttribute('aria-expanded', 'true');
  await less.click();
  await expect(cells).toHaveText(preview);
});

test('period picker asks the server for the chosen window', async ({ page }) => {
  const { admin, host } = await seeded();
  await login(page, admin, `/hosts/${host.id}?c=system`);
  await expect(page.locator('[data-graph="cpu"]').getByTestId('chart')).toBeVisible();

  const windowOf = (url: string) => {
    const q = new URL(url).searchParams;
    return Number(q.get('to')) - Number(q.get('from'));
  };
  for (const [label, seconds, p] of [
    ['Сутки', 86_400, 'day'],
    ['Неделя', 7 * 86_400, 'week'],
    ['Месяц', 30 * 86_400, 'month'],
    ['Год', 365 * 86_400, 'year'],
    ['3 ч', 3 * 3600, 'h3'],
  ] as const) {
    const request = page.waitForRequest(
      (r) => r.url().includes('/data?') && windowOf(r.url()) === seconds,
    );
    await page.getByText(label, { exact: true }).click();
    await request;
    await expect(page).toHaveURL(new RegExp(`p=${p}`));
  }
});

test('the host page refreshes by itself with new points', async ({ page }) => {
  const { admin, host } = await seeded();
  await login(page, admin, `/hosts/${host.id}?c=system`);
  const chart = page.locator('[data-graph="cpu"]').getByTestId('chart');
  await expect(chart).toHaveAttribute('data-points', '27');
  await sendMetrics(host.token, `@ts ${nowSec() + 5}\n${cpu(70, 5)}`);
  await expect(chart).toHaveAttribute('data-points', '28', { timeout: 25_000 });
  await expect(page.locator('[data-graph="cpu"]').getByTestId('legend')).toContainText('User 70');
});

test('an unknown host is reported as not found or no access', async ({ page }) => {
  const admin = await createAdmin();
  await login(page, admin, '/hosts/doesnotexist');
  await expect(page.getByRole('alert')).toHaveText('Не найдено или нет доступа.');
});

test('a graph without data in the period says so', async ({ page }) => {
  const admin = await createAdmin();
  const host = addHost(uniq('old'));
  // data only from 40 hours ago: the 3-hour window is empty
  await backfill(host.token, { count: 5, end: nowSec() - 40 * 3600 }, () => cpu(1, 2));
  await login(page, admin, `/hosts/${host.id}?c=system`);
  await expect(page.getByTestId('chart-empty')).toHaveText('Нет данных за период');
});

test.describe('at 360 px with touch', () => {
  test.use({ viewport: { width: 360, height: 740 }, hasTouch: true });

  test('nothing overflows, targets are finger-sized, a tap on the chart shows the moment', async ({
    page,
  }) => {
    const { admin, host } = await seeded();
    await login(page, admin, `/hosts/${host.id}?c=system`);
    const chart = page.locator('[data-graph="cpu"]').getByTestId('chart');
    await expect(chart.locator('canvas').first()).toBeVisible();

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBe(0);
    const box = await chart.boundingBox();
    expect(box?.width).toBeLessThanOrEqual(360);
    expect(box?.width).toBeGreaterThan(250);

    for (const target of [
      page.getByRole('button', { name: /^system, / }),
      page.locator('label', { hasText: 'Сутки' }),
    ]) {
      expect((await target.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    }

    const over = chart.locator('.u-over');
    const o = await over.boundingBox();
    // the time line is always there (no layout jump); a tap moves it to the touched moment
    const moment = page.locator('[data-graph="cpu"]').getByTestId('legend-moment');
    const before = (await moment.textContent())?.trim();
    expect(before).not.toBe('');
    const heightBefore = (await page.locator('[data-graph="cpu"]').boundingBox())?.height;
    await page.touchscreen.tap(
      (o?.x ?? 0) + (o?.width ?? 0) / 2,
      (o?.y ?? 0) + (o?.height ?? 0) / 2,
    );
    await expect(moment).not.toHaveText(before as string);
    expect((await page.locator('[data-graph="cpu"]').boundingBox())?.height).toBe(heightBefore);
  });
});

test('the host line shows the OS version once, the bare OS only without a version', async ({
  page,
}) => {
  const admin = await createAdmin();
  const withVersion = addHost(uniq('osv'));
  await sendMetrics(
    withVersion.token,
    `@os windows\n@os_version Windows 11 Pro 24H2\n@ts ${nowSec()}\n${cpu(1, 2)}`,
  );
  const bare = addHost(uniq('osb'));
  await sendMetrics(bare.token, `@os freebsd\n@ts ${nowSec()}\n${cpu(1, 2)}`);

  await login(page, admin, `/hosts/${withVersion.id}`);
  const meta = page.locator('p', { hasText: 'на связи' }).first();
  await expect(meta).toContainText('Windows 11 Pro 24H2');
  await expect(meta).not.toContainText('windows');
  // the first category is system and it is open by default
  await expect(page.getByRole('button', { name: /^system, / })).toHaveAttribute(
    'aria-pressed',
    'true',
  );

  await page.goto(`/hosts/${bare.id}`);
  await expect(meta).toContainText('freebsd');
});
