import { expect, test } from '@playwright/test';
import { apiAs, createAdmin, createUser } from './hub.ts';
import { login } from './ui.ts';

test('backups: make one now, it is listed and verified, verify again', async ({ page }) => {
  const admin = await createAdmin();
  await login(page, admin, '/admin/system');
  const before = await page.locator('[data-backup]').count();
  await page.getByRole('button', { name: 'Сделать копию сейчас' }).click();
  await expect(page.locator('[data-backup]')).toHaveCount(before + 1, { timeout: 30_000 });
  const row = page.locator('[data-backup]').first();
  await expect(row).toContainText('ручная');
  await expect(row.getByTestId('verify-state')).toContainText('проверена');
  await row.getByRole('button', { name: 'Проверить' }).click();
  await expect(row.getByTestId('verify-state')).toContainText('проверена');
});

test('the journal shows what happened, newest first', async ({ page }) => {
  const admin = await createAdmin();
  const call = await apiAs(admin);
  await call('POST', '/admin/backups');
  const events = (await call('GET', '/admin/events?limit=5')) as {
    items: { kind: string }[];
    total: number;
  };
  expect(events.total).toBeGreaterThan(0);
  const newest = events.items[0]?.kind as string;

  await login(page, admin, '/admin/journal');
  await expect(page.getByTestId('journal').locator('[data-kind]').first()).toHaveAttribute(
    'data-kind',
    newest,
  );
});

test('Telegram bot: a malformed token is refused; connecting and disconnecting', async ({
  page,
}) => {
  const admin = await createAdmin();
  await login(page, admin, '/admin/system');
  await expect(page.getByTestId('bot-state')).toContainText('Бот не подключён');
  await page.getByLabel('Токен бота').fill('not a token');
  await page.getByRole('button', { name: 'Подключить' }).click();
  await expect(page.getByRole('alert')).toBeVisible();

  // Telegram itself is not reachable from tests: the integration calls are answered here
  let configured = false;
  await page.route('**/api/v1/admin/integrations/telegram', async (route) => {
    const method = route.request().method();
    if (method === 'PUT') configured = true;
    if (method === 'DELETE') {
      configured = false;
      return route.fulfill({ status: 204, body: '' });
    }
    return route.fulfill({ json: { configured, bot: configured ? '@looq_bot' : null } });
  });
  await page.getByLabel('Токен бота').fill('123456:ABC-DEF');
  await page.getByRole('button', { name: 'Подключить' }).click();
  await expect(page.getByTestId('bot-state')).toContainText('Бот подключён: @looq_bot.');

  await page.getByRole('button', { name: 'Отключить бота' }).first().click();
  await expect(page.getByText('привязки чатов всех пользователей снимутся')).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: 'Отключить бота' }).click();
  await expect(page.getByTestId('bot-state')).toContainText('Бот не подключён');
});

test('system screens are not found for a user', async ({ page }) => {
  const admin = await createAdmin();
  const user = await createUser(admin);
  await login(page, user, '/admin/system');
  await expect(page.getByText('Не найдено или нет доступа.')).toBeVisible();
  await page.goto('/admin/journal');
  await expect(page.getByText('Не найдено или нет доступа.')).toBeVisible();
});
