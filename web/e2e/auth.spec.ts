import { expect, test } from '@playwright/test';
import { createAdmin, inviteToken, mailTo, PASSWORD, uniq } from './hub.ts';

test('the app starts against the real Hub and fits the screen', async ({ page }) => {
  await page.goto('/login');
  await expect(page.getByRole('heading', { name: 'Вход' })).toBeVisible();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBe(0);
});

test('a visitor is sent to login and comes back to the page after it', async ({ page }) => {
  const { email, password } = await createAdmin();
  await page.goto('/somewhere');
  await expect(page).toHaveURL(/\/login\?next=%2Fsomewhere$/);
  await page.getByLabel('Почта').fill(email);
  await page.getByLabel('Пароль').fill(password);
  await page.getByRole('button', { name: 'Войти' }).click();
  await expect(page).toHaveURL(/\/somewhere$/);
  await expect(page.getByText('Не найдено или нет доступа.')).toBeVisible();
});

test('a wrong password shows an error and stays on the login page', async ({ page }) => {
  const { email } = await createAdmin();
  await page.goto('/login');
  await page.getByLabel('Почта').fill(email);
  await page.getByLabel('Пароль').fill('not the password');
  await page.getByRole('button', { name: 'Войти' }).click();
  await expect(page.getByRole('alert')).toHaveText('Неверная почта или пароль.');
  await expect(page).toHaveURL(/\/login$/);
});

test('login, then logout closes the session', async ({ page }) => {
  const { email, password } = await createAdmin();
  await page.goto('/login');
  await page.getByLabel('Почта').fill(email);
  await page.getByLabel('Пароль').fill(password);
  await page.getByRole('button', { name: 'Войти' }).click();
  await expect(page.getByRole('button', { name: 'Выйти' })).toBeVisible();
  await page.getByRole('button', { name: 'Выйти' }).click();
  await expect(page).toHaveURL(/\/login$/);
  await page.goto('/');
  await expect(page).toHaveURL(/\/login\?next=%2F$/);
});

test('an invitation creates the account; the token leaves the address bar', async ({ page }) => {
  const email = `${uniq('new')}@example.com`;
  const token = inviteToken(email);
  await page.goto(`/invite#${token}`);
  await expect(page.getByText(`Приглашение для ${email}`)).toBeVisible();
  await expect(page).not.toHaveURL(new RegExp(token));
  await page.getByLabel('Имя').fill('Anna');
  await page.getByLabel('Новый пароль').fill(PASSWORD);
  await page.getByRole('button', { name: 'Создать учётную запись' }).click();
  await expect(page.getByRole('button', { name: 'Выйти' })).toBeVisible();

  // the invite is single-use
  await page.goto(`/invite#${token}`);
  await expect(page.getByText('Приглашение не найдено')).toBeVisible();
});

test('an invite page without a token says so', async ({ page }) => {
  await page.goto('/invite');
  await expect(page.getByText('В ссылке нет приглашения.')).toBeVisible();
});

test('the first administrator (invite without email) enters the email too', async ({ page }) => {
  // the shared test Hub already has users, so its first-admin invite is mocked
  await page.route('**/api/v1/auth/invite/check', (route) =>
    route.fulfill({ json: { email: null, expiresAt: 4_000_000_000 } }),
  );
  let sent: Record<string, unknown> = {};
  await page.route('**/api/v1/auth/invite/accept', (route) => {
    sent = route.request().postDataJSON();
    return route.fulfill({ status: 400, json: { error: { code: 'stop', message: 'stop here' } } });
  });
  await page.goto('/invite#first-admin-token');
  await expect(page.getByText('Первый администратор Looq')).toBeVisible();
  await page.getByLabel('Почта').fill('boss@example.com');
  await page.getByLabel('Имя').fill('Boss');
  await page.getByLabel('Новый пароль').fill(PASSWORD);
  await page.getByRole('button', { name: 'Создать учётную запись' }).click();
  await expect(page.getByRole('alert')).toHaveText('stop here');
  expect(sent).toMatchObject({
    token: 'first-admin-token',
    email: 'boss@example.com',
    name: 'Boss',
  });
});

test('password reset: request a link, set a new password, log in with it', async ({ page }) => {
  const { email } = await createAdmin('reset');
  await page.goto('/login');
  await page.getByRole('link', { name: 'Забыли пароль?' }).click();
  await page.getByLabel('Почта').fill(email);
  await page.getByRole('button', { name: 'Отправить ссылку' }).click();
  await expect(page.getByText('Если такая почта есть')).toBeVisible();

  const letter = await mailTo(email);
  const link = /\/reset#(\S+)/.exec(letter)?.[1];
  expect(link).toBeTruthy();
  await page.goto(`/reset#${link}`);
  await expect(page).not.toHaveURL(new RegExp(link as string));
  await page.getByLabel('Новый пароль').fill('a brand new password');
  await page.getByRole('button', { name: 'Сохранить пароль' }).click();
  await expect(page.getByText('Пароль изменён')).toBeVisible();

  await page.getByRole('link', { name: 'Ко входу' }).click();
  await page.getByLabel('Почта').fill(email);
  await page.getByLabel('Пароль').fill('a brand new password');
  await page.getByRole('button', { name: 'Войти' }).click();
  await expect(page.getByRole('button', { name: 'Выйти' })).toBeVisible();
});

test('a used or broken reset link is refused', async ({ page }) => {
  await page.goto('/reset#nonsense');
  await page.getByLabel('Новый пароль').fill('some long password');
  await page.getByRole('button', { name: 'Сохранить пароль' }).click();
  await expect(page.getByRole('alert')).toHaveText('Ссылка недействительна или просрочена.');
});

test('touch targets of the login form are at least 44 px', async ({ page }) => {
  await page.goto('/login');
  for (const el of [
    page.getByLabel('Почта'),
    page.getByRole('button', { name: 'Войти' }),
    page.getByRole('link', { name: 'Забыли пароль?' }),
  ]) {
    const box = await el.boundingBox();
    expect(box?.height).toBeGreaterThanOrEqual(44);
  }
});
