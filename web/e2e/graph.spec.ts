import { expect, test } from '@playwright/test';
import { addHost, apiAs, backfill, createAdmin, nowSec, uniq } from './hub.ts';
import { login } from './ui.ts';

const GIB = 1_073_741_824;
const disk = (used: number) =>
  `@plugin disk\ngraph disk_root\ntitle Disk /\nvlabel bytes\ncategory disk\nbase 1024\n` +
  `used.label Used\nused.value ${used}\nused.warning >${GIB / 2}\nused.critical >${GIB}\n` +
  `free.label Free\nfree.value ${3 * GIB}\n`;

async function seeded(count = 30, step = 10) {
  const admin = await createAdmin();
  const host = addHost(uniq('gr'));
  await backfill(host.token, { count, step }, (i) => disk(i < count - 1 ? GIB / 4 : 1.5 * GIB));
  return { admin, host };
}

type Box = { x: number; y: number; width: number; height: number };

test('the host page links to the graph; fields, thresholds and their source are shown', async ({
  page,
}) => {
  const { admin, host } = await seeded();
  await login(page, admin, `/hosts/${host.id}?c=disk`);
  // thresholds are drawn on the host page's small chart too
  await expect(page.getByTestId('chart')).toHaveAttribute('data-thresholds', '2');
  await page.getByRole('link', { name: 'Disk /' }).click();
  await expect(page).toHaveURL(new RegExp(`/hosts/${host.id}/graphs/disk_root\\?p=h3`));
  await expect(page.getByRole('heading', { name: 'Disk /', level: 1 })).toBeVisible();

  const used = page.locator('[data-field="used"]');
  await expect(used.getByText('1,5Gi')).toBeVisible();
  await expect(used.getByText('авария', { exact: true }).first()).toBeVisible({ timeout: 30_000 });
  await expect(used).toContainText('предупреждение: >512Mi · из плагина');
  await expect(used).toContainText('авария: >1Gi · из плагина');
  await expect(page.locator('[data-field="free"]')).toContainText('авария: нет');
  // the critical and warning values are drawn as lines
  await expect(page.getByTestId('chart')).toHaveAttribute('data-thresholds', '2');
  await expect(page.getByTestId('chart').locator('canvas').first()).toBeVisible();
});

test('range buttons zoom and move the window, reset returns to the preset', async ({ page }) => {
  const { admin, host } = await seeded();
  await login(page, admin, `/hosts/${host.id}/graphs/disk_root`);
  await expect(page.getByTestId('chart')).toBeVisible();
  const span = () => {
    const q = new URL(page.url()).searchParams;
    return Number(q.get('to')) - Number(q.get('from'));
  };

  await page.getByRole('button', { name: /Приблизить/ }).click();
  await expect(page).toHaveURL(/from=\d+&to=\d+/);
  expect(span()).toBe(5400);
  await page.getByRole('button', { name: /Раньше/ }).click();
  await expect
    .poll(() => Number(new URL(page.url()).searchParams.get('to')))
    .toBeLessThan(nowSec() - 2000);
  await page.getByRole('button', { name: /Отдалить/ }).click();
  await expect.poll(span).toBe(10_800);

  await page.getByRole('button', { name: 'Сбросить' }).click();
  await expect(page).not.toHaveURL(/from=/);
  await expect(page).toHaveURL(/p=h3/);
  // already at the present: nothing later to move to
  await expect(page.getByRole('button', { name: /Позже/ })).toBeDisabled();
});

test('a custom range from the date fields and a preset to leave it', async ({ page }) => {
  const { admin, host } = await seeded();
  await login(page, admin, `/hosts/${host.id}/graphs/disk_root`);
  await page.getByRole('button', { name: 'Свой диапазон' }).click();
  await page.getByLabel('С', { exact: true }).fill('2026-11-01T10:00');
  await page.getByLabel('По', { exact: true }).fill('2026-11-01T12:00');
  await page.getByRole('button', { name: 'Показать' }).click();
  const q = () => new URL(page.url()).searchParams;
  await expect.poll(() => Number(q().get('to')) - Number(q().get('from'))).toBe(7200);
  await page.getByText('Сутки', { exact: true }).click();
  await expect(page).not.toHaveURL(/from=/);
  await expect(page).toHaveURL(/p=day/);
});

test('mouse selection zooms into the window', async ({ page }, info) => {
  test.skip(info.project.name === 'phone', 'selection is a mouse gesture; touch has the buttons');
  const { admin, host } = await seeded();
  await login(page, admin, `/hosts/${host.id}/graphs/disk_root`);
  const over = page.locator('.u-over').first();
  await over.waitFor();
  const b = (await over.boundingBox()) as Box;
  await page.mouse.move(b.x + b.width * 0.7, b.y + 50);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width * 0.95, b.y + 50, { steps: 5 });
  await page.mouse.up();
  await expect(page).toHaveURL(/from=\d+&to=\d+/);
  const q = new URL(page.url()).searchParams;
  const span = Number(q.get('to')) - Number(q.get('from'));
  expect(span).toBeGreaterThan(0);
  expect(span).toBeLessThan(3 * 3600 * 0.4);
  await page.getByRole('button', { name: 'Сбросить' }).click();
  await expect(page).not.toHaveURL(/from=/);
});

test('rolled-up data shows the min-max area around the average', async ({ page }) => {
  test.setTimeout(170_000);
  // 6 hours at one point a minute; the 5-minute rollup appears within a minute of the upload
  const admin = await createAdmin();
  const host = addHost(uniq('roll'));
  await backfill(host.token, { count: 360, step: 60 }, (i) =>
    disk(GIB / 4 + (i % 10) * (GIB / 40)),
  );
  await login(page, admin, `/hosts/${host.id}/graphs/disk_root?p=day`);
  await expect(page.getByTestId('chart')).toHaveAttribute('data-spread', '1', { timeout: 130_000 });
});

test('the event feed pages through the events of a host', async ({ page }) => {
  const admin = await createAdmin();
  const host = addHost(uniq('ev'));
  const fields = Array.from({ length: 25 }, (_, i) => `f${String(i).padStart(2, '0')}`);
  const plugin = (v: number) =>
    `@plugin many\ngraph many\ntitle Many\ncategory misc\n${fields
      .map((f) => `${f}.value ${v}\n${f}.critical >1\n`)
      .join('')}`;
  await backfill(host.token, { count: 3 }, () => plugin(5));
  await login(page, admin, `/hosts/${host.id}`);
  const feed = page.getByTestId('events');
  await expect(page.getByTestId('events-page')).toHaveText('1–20 из 25', { timeout: 40_000 });
  await expect(feed.getByText('→ авария').first()).toBeVisible();
  await expect(feed.locator('> *')).toHaveCount(20);
  await page.getByRole('button', { name: 'Старее' }).click();
  await expect(page.getByTestId('events-page')).toHaveText('21–25 из 25');
  await expect(page.getByRole('button', { name: 'Старее' })).toBeDisabled();
  await page.getByRole('button', { name: 'Новее' }).click();
  await expect(page.getByTestId('events-page')).toHaveText('1–20 из 25');
});

test('an unknown graph is reported as not found', async ({ page }) => {
  const { admin, host } = await seeded();
  await login(page, admin, `/hosts/${host.id}/graphs/nope`);
  await expect(page.getByRole('alert')).toHaveText('Не найдено или нет доступа.');
});

test.describe('at 360 px with touch', () => {
  test.use({ viewport: { width: 360, height: 740 }, hasTouch: true });

  test('the detail page fits, buttons are finger-sized and a tap shows values', async ({
    page,
  }) => {
    const { admin, host } = await seeded();
    await login(page, admin, `/hosts/${host.id}/graphs/disk_root`);
    const chart = page.getByTestId('chart');
    await expect(chart.locator('canvas').first()).toBeVisible();
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBe(0);
    expect((await chart.boundingBox())?.width).toBeLessThanOrEqual(360);
    for (const name of [/Раньше/, /Приблизить/, /Отдалить/, 'Свой диапазон']) {
      const box = await page.getByRole('button', { name }).boundingBox();
      expect(box?.height).toBeGreaterThanOrEqual(44);
    }
    const o = (await chart.locator('.u-over').boundingBox()) as Box;
    const moment = page.getByTestId('legend-moment').first();
    const before = await moment.textContent();
    expect(before?.trim()).not.toBe('');
    await page.touchscreen.tap(o.x + o.width / 2, o.y + o.height / 2);
    await expect(moment).not.toHaveText(before ?? '');
  });
});

test('breadcrumbs lead from the graph back through the host and group to the list', async ({
  page,
}) => {
  const { admin, host } = await seeded();
  const call = await apiAs(admin);
  const group = (await call('POST', '/groups', { name: uniq('Crumbs') })) as {
    id: string;
    name: string;
  };
  const detail = (await call('GET', `/hosts/${host.id}`)) as { version: number; name: string };
  await call(
    'PATCH',
    `/hosts/${host.id}`,
    { groupId: group.id },
    { 'if-match': `"${detail.version}"` },
  );

  await login(page, admin, `/hosts/${host.id}/graphs/disk_root`);
  const path = page.getByRole('navigation', { name: 'Путь' });
  await expect(path.getByText('Disk /')).toHaveAttribute('aria-current', 'page');
  await path.getByRole('link', { name: detail.name }).click();
  await expect(page).toHaveURL(`/hosts/${host.id}?c=disk`);

  // on the host page the host is the current page; the group leads to its place in the list
  // the group is named once, in the path: not again in the line under the title
  await expect(page.getByText(group.name)).toHaveCount(1);
  await expect(path.getByText(detail.name)).toHaveAttribute('aria-current', 'page');
  await path.getByRole('link', { name: group.name }).click();
  await expect(page).toHaveURL(new RegExp(`/#g${group.id}$`));
  await expect(page.getByText(group.name)).toBeVisible();

  await page.goBack();
  await page
    .getByRole('navigation', { name: 'Путь' })
    .getByRole('link', { name: 'Главная' })
    .click();
  await expect(page).toHaveURL(/\/$/);
});
