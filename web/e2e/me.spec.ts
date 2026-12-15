import { expect, test } from '@playwright/test';
import { addHost, apiAs, backfill, createAdmin, PASSWORD, uniq } from './hub.ts';
import { login } from './ui.ts';

const disk = (v: number) =>
  `@plugin disk\ngraph disk_root\ntitle Disk /\ncategory disk\nused.label Used\nused.value ${v}\n`;

test('profile: rename, language switch, and both are stored on the server', async ({ page }) => {
  const admin = await createAdmin();
  const call = await apiAs(admin);
  await login(page, admin, '/profile');
  await page.getByLabel('Имя').fill('Renamed Admin');
  await page.getByRole('button', { name: 'Сохранить' }).click();
  await expect
    .poll(async () => ((await call('GET', '/me')) as { name: string }).name)
    .toBe('Renamed Admin');

  await page.getByLabel('Язык').first().click();
  await page.getByRole('option', { name: 'English' }).click();
  await expect(page.getByRole('heading', { name: 'Profile', level: 1 })).toBeVisible();
  await expect
    .poll(async () => ((await call('GET', '/me')) as { locale: string }).locale)
    .toBe('en');
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Profile', level: 1 })).toBeVisible();
});

test('profile: the theme is switched and survives a reload', async ({ page }) => {
  const admin = await createAdmin();
  await login(page, admin, '/profile');
  const html = page.locator('html');
  await page.getByTestId('theme').getByText('Тёмная').click();
  await expect(html).toHaveAttribute('data-mantine-color-scheme', 'dark');
  await page.reload();
  await expect(html).toHaveAttribute('data-mantine-color-scheme', 'dark');
  await page.getByTestId('theme').getByText('Светлая').click();
  await expect(html).toHaveAttribute('data-mantine-color-scheme', 'light');
});

test('a profile name changed elsewhere offers keep mine / take theirs', async ({ page }) => {
  const admin = await createAdmin();
  const call = await apiAs(admin);
  await login(page, admin, '/profile');
  await expect(page.getByLabel('Имя')).toHaveValue('Test Admin');
  const me = (await call('GET', '/me')) as { version: number };
  await call('PATCH', '/me', { name: 'Theirs' }, { 'if-match': `"${me.version}"` });
  await page.getByLabel('Имя').fill('Mine');
  await page.getByRole('button', { name: 'Сохранить' }).click();
  await expect(page.getByTestId('conflict')).toBeVisible();
  await page.getByRole('button', { name: 'Оставить моё' }).click();
  await expect.poll(async () => ((await call('GET', '/me')) as { name: string }).name).toBe('Mine');
});

test('password change: a wrong current password is refused, the new one works', async ({
  page,
}) => {
  const admin = await createAdmin();
  await login(page, admin, '/profile');
  await page.getByLabel('Текущий пароль').fill('not my password');
  await page.getByLabel('Новый пароль').fill('a brand new password');
  await page.getByRole('button', { name: 'Сменить пароль' }).click();
  await expect(page.getByRole('alert')).toHaveText('Текущий пароль неверный.');

  await page.getByLabel('Текущий пароль').fill(PASSWORD);
  await page.getByRole('button', { name: 'Сменить пароль' }).click();
  await expect(page.getByText('Пароль изменён')).toBeVisible();
  await page.getByRole('button', { name: 'Выйти' }).click();
  await login(page, { email: admin.email, password: 'a brand new password' });
});

test('notification level and mail switch are saved one after another', async ({ page }) => {
  const admin = await createAdmin();
  const call = await apiAs(admin);
  await login(page, admin, '/profile');
  await page.getByLabel('Минимальный уровень').first().click();
  await page.getByRole('option', { name: 'Только аварии' }).click();
  await expect
    .poll(async () => ((await call('GET', '/me')) as { notifyLevel: string }).notifyLevel)
    .toBe('critical');
  await page.getByLabel('Присылать на почту').click({ force: true });
  await expect
    .poll(async () => ((await call('GET', '/me')) as { notifyEmail: boolean }).notifyEmail)
    .toBe(false);
});

test('Telegram: not set up, then link by the bot and unlink', async ({ page }) => {
  const admin = await createAdmin();
  await login(page, admin, '/profile');
  await expect(page.getByText('Бот Telegram на сервере не настроен.')).toBeVisible();

  // the Bot API is not reachable from tests: the three calls are answered here
  let linked = false;
  await page.route('**/api/v1/me/telegram', async (route) => {
    const method = route.request().method();
    if (method === 'DELETE') {
      linked = false;
      return route.fulfill({ status: 204, body: '' });
    }
    return route.fulfill({
      json: { available: true, linked, linkedAt: linked ? 1_800_000_000 : null },
    });
  });
  await page.route('**/api/v1/me/telegram/link', (route) =>
    route.fulfill({
      json: { code: 'abc123', url: 'https://t.me/looq_bot?start=abc123', expiresAt: 1_900_000_000 },
    }),
  );
  await page.reload();
  await expect(page.getByTestId('telegram-state')).toHaveText('Не привязан.');
  await page.getByRole('button', { name: 'Привязать', exact: true }).click();
  const bot = page.getByRole('link', { name: 'Открыть бота' });
  await expect(bot).toHaveAttribute('href', 'https://t.me/looq_bot?start=abc123');
  await expect(page.getByText('abc123')).toBeVisible();

  linked = true; // the user pressed Start in Telegram; the page notices by polling
  await expect(page.getByTestId('telegram-state')).toContainText('Привязан', { timeout: 10_000 });
  await page.getByRole('button', { name: 'Отвязать' }).click();
  await expect(page.getByTestId('telegram-state')).toHaveText('Не привязан.');
});

test('notifications are on by default; muting a host says until when and can be undone', async ({
  page,
}) => {
  const admin = await createAdmin();
  const name = uniq('sub');
  const host = addHost(name);
  await backfill(host.token, { count: 3 }, () => disk(1));
  await login(page, admin, `/hosts/${host.id}`);
  const status = page.getByTestId('mute-status');
  await expect(status).toHaveCount(0);
  // the bell offers a period
  await page.getByRole('button', { name: 'Отключить уведомления' }).click();
  await page.getByRole('menuitem', { name: 'На час' }).click();
  await expect(status).toContainText('Уведомления отключены до');

  // the list explains the silence too
  await page.goto('/');
  await expect(
    page.getByRole('link', { name: new RegExp(name) }).getByText(/уведомления отключены/),
  ).toBeVisible();

  await page.goto(`/hosts/${host.id}`);
  await page.getByTestId('mute-status').getByRole('button', { name: 'Включить' }).click();
  await expect(page.getByTestId('mute-status')).toHaveCount(0);
  // until cancelled
  await page.getByRole('button', { name: 'Отключить уведомления' }).click();
  await page.getByRole('menuitem', { name: 'Пока не включу' }).click();
  await expect(page.getByTestId('mute-status').getByText('Уведомления отключены')).toBeVisible();
  await expect(page.getByTestId('mute-status')).not.toContainText(/отключены до/);
});

test('mutes: a host for an hour, a field until cancelled; both are listed and removable', async ({
  page,
}) => {
  const admin = await createAdmin();
  const host = addHost(uniq('mut'));
  await backfill(host.token, { count: 3 }, () => disk(1));
  await login(page, admin, `/hosts/${host.id}`);
  await page.getByRole('button', { name: 'Отключить уведомления' }).click();
  await page.getByRole('menuitem', { name: 'На час' }).click();
  await expect(page.getByTestId('mute-status')).toBeVisible();
  // the bell is crossed out meanwhile and turns them back on by itself
  await expect(page.getByRole('button', { name: 'Включить' }).first()).toBeVisible();

  await page.goto(`/hosts/${host.id}/graphs/disk_root`);
  // the button itself turns notifications off until cancelled
  await page.getByRole('button', { name: /Отключить уведомления: поле/ }).click();

  await page.goto('/profile');
  const mutes = page.getByTestId('mutes');
  const hostRow = mutes.locator('[data-mute]', { hasText: 'вся машина' }).first();
  await expect(hostRow).toContainText('до ');
  const fieldRow = mutes.locator('[data-mute]', { hasText: 'disk_root.used' }).first();
  await expect(fieldRow).toContainText('до отмены');
  await fieldRow.getByRole('button', { name: 'Включить' }).click();
  await expect(mutes.locator('[data-mute]', { hasText: 'disk_root.used' })).toHaveCount(0);
});
