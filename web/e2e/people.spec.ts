import { expect, test } from '@playwright/test';
import {
  addHost,
  apiAs,
  backfill,
  createAdmin,
  createUser,
  mailTo,
  PASSWORD,
  uniq,
} from './hub.ts';
import { login } from './ui.ts';

const cpu = (v: number) => `@plugin cpu\ngraph cpu\ntitle CPU\ncategory system\nuser.value ${v}\n`;
const disk = (v: number) =>
  `@plugin disk\ngraph disk_root\ntitle Disk /\ncategory disk\nused.value ${v}\n`;

test('an invitation by mail: the letter carries the link, the invited user joins the list', async ({
  page,
  browser,
}) => {
  const admin = await createAdmin();
  const email = `${uniq('inv')}@example.com`;
  await login(page, admin, '/admin/users');
  await page.getByLabel('Почта').fill(email);
  await page.getByRole('button', { name: 'Пригласить' }).click();
  await expect(page.getByTestId('invite-result')).toContainText(`отправлено на ${email}`);
  await expect(page.locator(`[data-invite="${email}"]`)).toBeVisible();

  const letter = await mailTo(email);
  const token = /\/invite#(\S+)/.exec(letter)?.[1] as string;
  const guest = await (await browser.newContext({ locale: 'ru-RU' })).newPage();
  await guest.goto(`/invite#${token}`);
  await guest.getByLabel('Имя').fill('Guest');
  await guest.getByLabel('Новый пароль').fill(PASSWORD);
  await guest.getByRole('button', { name: 'Создать учётную запись' }).click();
  await expect(guest.getByRole('button', { name: 'Выйти' })).toBeVisible();

  await page.reload();
  await expect(page.locator(`[data-user="${email}"]`)).toBeVisible();
  await expect(page.locator(`[data-invite="${email}"]`)).toHaveCount(0);
});

test('without mail the invitation link is shown, and a pending invitation can be revoked', async ({
  page,
}) => {
  await page.route('**/api/v1/server-info', async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: { ...(await res.json()), mail: false } });
  });
  const admin = await createAdmin();
  const email = `${uniq('nomail')}@example.com`;
  await login(page, admin, '/admin/users');
  await page.getByLabel('Почта').fill(email);
  await page.getByRole('button', { name: 'Пригласить' }).click();
  await expect(page.getByTestId('invite-link')).toContainText('/invite#');
  const row = page.locator(`[data-invite="${email}"]`);
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: 'Отозвать' }).click();
  await expect(row).toHaveCount(0);
});

test('role change, and a disabled user cannot log in until enabled', async ({ page, browser }) => {
  const admin = await createAdmin();
  const user = await createUser(admin);
  const call = await apiAs(admin);
  await login(page, admin, '/admin/users');
  const row = page.locator(`[data-user="${user.email}"]`);

  await row.getByLabel('Роль').click();
  await page.getByRole('option', { name: 'Администратор' }).click();
  await expect
    .poll(async () => {
      const all = (await call('GET', '/users')) as { items: { email: string; role: string }[] };
      return all.items.find((u) => u.email === user.email)?.role;
    })
    .toBe('admin');

  await row.getByLabel('Отключён').click({ force: true });
  await expect(row.getByText('Отключён').first()).toBeVisible();
  const other = await (await browser.newContext({ locale: 'ru-RU' })).newPage();
  await other.goto('/login');
  await other.getByLabel('Почта').fill(user.email);
  await other.getByLabel('Пароль').fill(user.password);
  await other.getByRole('button', { name: 'Войти' }).click();
  await expect(other.getByRole('alert')).toHaveText('Пользователь отключён.');

  await row.getByLabel('Отключён').click({ force: true });
  await expect
    .poll(async () => {
      const all = (await call('GET', '/users')) as {
        items: { email: string; disabledAt: number | null }[];
      };
      return all.items.find((u) => u.email === user.email)?.disabledAt;
    })
    .toBeNull();
});

test('the last administrator refusal is explained', async ({ page }) => {
  const admin = await createAdmin();
  const user = await createUser(admin);
  await page.route('**/api/v1/users/*', (route) =>
    route.request().method() === 'PATCH'
      ? route.fulfill({
          status: 409,
          json: { error: { code: 'last_admin', message: 'The last admin', details: [] } },
        })
      : route.continue(),
  );
  await login(page, admin, '/admin/users');
  const row = page.locator(`[data-user="${user.email}"]`);
  await row.getByLabel('Отключён').click({ force: true });
  await expect(row.getByRole('alert')).toHaveText(
    'Нельзя снять или отключить последнего администратора.',
  );
});

test('groups: create, rename with a conflict, order, delete', async ({ page }) => {
  const admin = await createAdmin();
  const call = await apiAs(admin);
  const tag = uniq('grp');
  await login(page, admin, '/admin/groups');
  for (const n of [`A-${tag}`, `B-${tag}`]) {
    await page.getByLabel('Новая группа').fill(n);
    await page.getByRole('button', { name: 'Создать' }).click();
    await expect(page.locator(`[data-group="${n}"]`)).toBeVisible();
  }
  const a = page.locator(`[data-group="A-${tag}"]`);
  const b = page.locator(`[data-group="B-${tag}"]`);
  const indexOf = async (name: string) =>
    page
      .locator('[data-testid=groups] > [data-group]')
      .evaluateAll((els, n) => els.findIndex((e) => e.getAttribute('data-group') === n), name);
  expect(await indexOf(`B-${tag}`)).toBeGreaterThan(await indexOf(`A-${tag}`));
  await b.getByRole('button', { name: /Выше/ }).click();
  await expect
    .poll(async () => (await indexOf(`B-${tag}`)) < (await indexOf(`A-${tag}`)))
    .toBe(true);

  // rename while somebody else renames the same group
  const list = (await call('GET', '/groups')) as {
    items: { id: string; name: string; version: number }[];
  };
  const mine = list.items.find((g) => g.name === `A-${tag}`);
  await call(
    'PATCH',
    `/groups/${mine?.id}`,
    { name: `theirs-${tag}` },
    { 'if-match': `"${mine?.version}"` },
  );
  await a.getByLabel('Название').fill(`mine-${tag}`);
  await a.getByRole('button', { name: 'Переименовать' }).click();
  await expect(page.getByTestId('conflict')).toBeVisible();
  await page.getByRole('button', { name: 'Оставить моё' }).click();
  await expect(page.locator(`[data-group="mine-${tag}"]`)).toBeVisible();

  const gone = page.locator(`[data-group="B-${tag}"]`);
  await gone.getByRole('button', { name: 'Удалить группу' }).click();
  await page.getByRole('button', { name: 'Удалить', exact: true }).click();
  await expect(gone).toHaveCount(0);
});

test('group access: the user sees the group hosts; removing it takes them away', async ({
  page,
  browser,
}) => {
  const admin = await createAdmin();
  const user = await createUser(admin);
  const call = await apiAs(admin);
  const tag = uniq('ga');
  const group = (await call('POST', '/groups', { name: `Team ${tag}` })) as { id: string };
  const host = addHost(`team-host-${tag}`);
  const v = (await call('GET', `/hosts/${host.id}`)) as { version: number };
  await call('PATCH', `/hosts/${host.id}`, { groupId: group.id }, { 'if-match': `"${v.version}"` });
  await backfill(host.token, { count: 3 }, () => cpu(1));

  await login(page, admin, '/admin/groups');
  await page
    .locator(`[data-group="Team ${tag}"]`)
    .getByRole('button', { name: 'Доступ к группе' })
    .click();
  await page.getByPlaceholder('Выберите пользователя').click();
  await page.getByRole('option', { name: new RegExp(user.email) }).click();
  await page.getByRole('button', { name: 'Добавить', exact: true }).click();
  await expect(
    page.locator(`[data-testid=group-access] [data-user="${user.email}"]`),
  ).toBeVisible();

  const guest = await (await browser.newContext({ locale: 'ru-RU' })).newPage();
  await login(guest, user);
  await expect(guest.getByText(`team-host-${tag}`).first()).toBeVisible();

  // the admin's host access list shows the grant as coming through the group, read-only
  await page.goto(`/hosts/${host.id}/settings`);
  const row = page.locator(`[data-testid=host-access] [data-user="${user.email}"]`);
  await expect(row).toHaveAttribute('data-via', 'group');
  await expect(row).toContainText('через группу');
  await expect(row.getByRole('button')).toHaveCount(0);

  await page.goto('/admin/groups');
  await page
    .locator(`[data-group="Team ${tag}"]`)
    .getByRole('button', { name: 'Доступ к группе' })
    .click();
  await page
    .locator(`[data-testid=group-access] [data-user="${user.email}"]`)
    .getByRole('button', { name: 'Убрать' })
    .click();
  await guest.reload();
  await expect(guest.getByText(`team-host-${tag}`)).toHaveCount(0);
});

test('host access: whole host, then categories only; remove', async ({ page, browser }) => {
  const admin = await createAdmin();
  const user = await createUser(admin);
  const host = addHost(uniq('acc'));
  await backfill(host.token, { count: 3 }, () => cpu(1) + disk(2));

  await login(page, admin, `/hosts/${host.id}/settings`);
  const panel = page.getByTestId('host-access');
  await panel.getByPlaceholder('Выберите пользователя').click();
  await page.getByRole('option', { name: new RegExp(user.email) }).click();
  await panel.getByRole('button', { name: 'Добавить', exact: true }).click();
  const row = panel.locator(`[data-user="${user.email}"]`);
  await expect(row).toContainText('Вся машина');

  const guest = await (await browser.newContext({ locale: 'ru-RU' })).newPage();
  await login(guest, user, `/hosts/${host.id}`);
  await expect(guest.getByRole('button', { name: /^system, / })).toBeVisible();
  await expect(guest.getByRole('button', { name: /^disk, / })).toBeVisible();

  await row.getByRole('button', { name: 'Изменить' }).click();
  await row.getByLabel('Вся машина').uncheck({ force: true });
  await row.getByLabel('disk', { exact: true }).check({ force: true });
  await row.getByRole('button', { name: 'Сохранить' }).click();
  await expect(row).toContainText('Категории: disk');
  await guest.reload();
  await expect(guest.getByRole('button', { name: /^disk, / })).toBeVisible();
  await expect(guest.getByRole('button', { name: /^system, / })).toHaveCount(0);

  await row.getByRole('button', { name: 'Убрать' }).click();
  await expect(row).toHaveCount(0);
  await guest.reload();
  await expect(guest.getByText('Не найдено или нет доступа.')).toBeVisible();
});
