import { expect, test } from '@playwright/test';
import {
  addHost,
  apiAs,
  backfill,
  createAdmin,
  createUser,
  nowSec,
  sendMetrics,
  uniq,
} from './hub.ts';
import { login } from './ui.ts';

const GIB = 1_073_741_824;
const disk = (used: number) =>
  `@plugin disk\ngraph disk_root\ntitle Disk /\nvlabel bytes\ncategory disk\nbase 1024\n` +
  `used.label Used\nused.value ${used}\nused.warning >${GIB / 2}\nused.critical >${GIB}\n`;

test('add a host: the token is shown once with install steps, and the agent can use it', async ({
  page,
}) => {
  const admin = await createAdmin();
  const name = uniq('new-host');
  await login(page, admin, '/admin/hosts');
  await page.getByRole('button', { name: 'Добавить машину' }).click();
  await page.getByLabel('Название').fill(name);
  await page.getByRole('button', { name: 'Создать' }).click();

  const token = (await page.getByTestId('token').textContent()) as string;
  expect(token.length).toBeGreaterThan(20);
  const steps = page.getByTestId('install-steps');
  await expect(steps).toContainText(`'${token}'`);
  await expect(page.getByTestId('install-oneliner')).toContainText('/agent/install.sh');
  await expect(page.getByTestId('install-oneliner')).toContainText('LOOQ_CODE=');
  await expect(steps).toContainText('systemctl enable --now looq-agent');
  await expect(steps).toContainText('LOOQ_HUB=http://localhost:4173');
  await page.getByText('FreeBSD (rc.d)', { exact: true }).click();
  await expect(steps).toContainText('sysrc looq_agent_enable=YES');
  await page.getByText('Windows', { exact: true }).click();
  await expect(page.getByTestId('install-oneliner')).toContainText('/agent/install.ps1');
  await expect(page.getByTestId('install-oneliner')).toContainText('$env:LOOQ_CODE=');
  await expect(steps).toContainText('install-windows.ps1 -Hub http://localhost:4173');

  // the token works: the host reports and turns up
  await sendMetrics(token, `@ts ${nowSec()}\n@plugin load\nload.value 0.5\n`);
  await page.getByRole('button', { name: 'Готово' }).click();
  await expect(page.locator(`[data-host="${name}"]`)).toBeVisible();
  await expect(page.locator(`[data-host="${name}"]`).getByText('в порядке')).toBeVisible({
    timeout: 5_000,
  });
});

test('rename and move to a group; a concurrent change offers keep mine / take theirs', async ({
  page,
}) => {
  const admin = await createAdmin();
  const call = await apiAs(admin);
  const tag = uniq('g');
  await call('POST', '/groups', { name: `Lab ${tag}` });
  const host = addHost(`old-${tag}`);
  await login(page, admin, `/hosts/${host.id}/settings`);

  await page.getByLabel('Название').fill(`mine-${tag}`);
  await page.getByPlaceholder('Без группы').click();
  await page.getByRole('option', { name: `Lab ${tag}` }).click();

  // somebody else renames the host first
  const detail = (await call('GET', `/hosts/${host.id}`)) as { version: number };
  await call(
    'PATCH',
    `/hosts/${host.id}`,
    { name: `theirs-${tag}` },
    { 'if-match': `"${detail.version}"` },
  );
  await page.getByRole('button', { name: 'Сохранить' }).click();
  await expect(page.getByTestId('conflict')).toBeVisible();
  await page.getByRole('button', { name: 'Оставить моё' }).click();
  await expect(page.getByTestId('conflict')).toHaveCount(0);
  const saved = (await call('GET', `/hosts/${host.id}`)) as {
    name: string;
    group: { name: string } | null;
  };
  expect(saved.name).toBe(`mine-${tag}`);
  expect(saved.group?.name).toBe(`Lab ${tag}`);

  // again, and this time take theirs
  await page.getByLabel('Название').fill(`mine2-${tag}`);
  const d2 = (await call('GET', `/hosts/${host.id}`)) as { version: number };
  await call(
    'PATCH',
    `/hosts/${host.id}`,
    { name: `theirs2-${tag}` },
    { 'if-match': `"${d2.version}"` },
  );
  await page.getByRole('button', { name: 'Сохранить' }).click();
  await page.getByRole('button', { name: 'Взять этот' }).click();
  await expect(page.getByLabel('Название')).toHaveValue(`theirs2-${tag}`);
});

test('host settings: breadcrumbs name the group and the host, the host leads back', async ({
  page,
}) => {
  const admin = await createAdmin();
  const call = await apiAs(admin);
  const tag = uniq('c');
  const group = (await call('POST', '/groups', { name: `Crumb ${tag}` })) as { id: string };
  const host = addHost(`crumb-${tag}`);
  const detail = (await call('GET', `/hosts/${host.id}`)) as { version: number };
  await call(
    'PATCH',
    `/hosts/${host.id}`,
    { groupId: group.id },
    { 'if-match': `"${detail.version}"` },
  );
  await login(page, admin, `/hosts/${host.id}/settings`);

  const path = page.getByRole('navigation', { name: 'Путь' });
  await expect(path.getByRole('link', { name: `Crumb ${tag}` })).toBeVisible();
  await expect(path.getByText('Настройки машины')).toHaveAttribute('aria-current', 'page');
  await path.getByRole('link', { name: `crumb-${tag}` }).click();
  await expect(page).toHaveURL(`/hosts/${host.id}`);
});

test('the "may be switched off" switch is saved with the host settings', async ({ page }) => {
  const admin = await createAdmin();
  const call = await apiAs(admin);
  const host = addHost(uniq('off'));
  await login(page, admin, `/hosts/${host.id}/settings`);
  const toggle = page.getByLabel('Машину могут выключать');
  await expect(toggle).not.toBeChecked();
  await toggle.check();
  await page.getByRole('button', { name: 'Сохранить' }).click();
  await expect(page.getByText('Сохранено')).toBeVisible();
  expect(((await call('GET', `/hosts/${host.id}`)) as { mayBeOff: boolean }).mayBeOff).toBe(true);
  await page.reload();
  await expect(page.getByLabel('Машину могут выключать')).toBeChecked();
});

test('host IP is detected from metrics, shown on the host page and can be overridden', async ({
  page,
}) => {
  const admin = await createAdmin();
  const host = addHost(uniq('ip'));
  await sendMetrics(host.token, `@ts ${nowSec()}\n@plugin load\nload.value 0.5\n`);

  await login(page, admin, `/hosts/${host.id}`);
  await expect(page.getByTestId('host-ip')).toContainText('127.0.0.1');

  await page.goto(`/hosts/${host.id}/settings`);
  await expect(page.getByText(/Определён автоматически: 127\.0\.0\.1/)).toBeVisible();
  await page.getByLabel('IP-адрес').fill('203.0.113.42');
  await page.getByRole('button', { name: 'Сохранить' }).click();
  await expect(page.getByText('Сохранено')).toBeVisible();

  await page.goto(`/hosts/${host.id}`);
  await expect(page.getByTestId('host-ip')).toContainText('203.0.113.42');
});

test('archive and restore from the archive', async ({ page }) => {
  const admin = await createAdmin();
  const host = addHost(uniq('arch'));
  await login(page, admin, `/hosts/${host.id}/settings`);
  await page.getByRole('button', { name: 'В архив' }).click();
  await expect(page.getByText('Машина в архиве.')).toBeVisible();
  await page.goto('/admin/hosts');
  await page.getByText('Архив', { exact: true }).click();
  await expect(page.locator('[data-host^="arch-"]').first()).toBeVisible();
  await page.locator('[data-host^="arch-"]').first().getByRole('link').click();
  await page.getByRole('button', { name: 'Вернуть из архива' }).click();
  await expect(page.getByRole('button', { name: 'В архив' })).toBeVisible();
});

test('delete needs the name typed; the trash restores the host', async ({ page }) => {
  const admin = await createAdmin();
  const name = uniq('del');
  const host = addHost(name);
  await login(page, admin, `/hosts/${host.id}/settings`);
  await page.getByRole('button', { name: 'Удалить машину' }).click();
  const confirm = page.getByRole('button', { name: 'Удалить', exact: true });
  await expect(confirm).toBeDisabled();
  await page.getByLabel('Название машины').fill('not the name');
  await expect(confirm).toBeDisabled();
  await page.getByLabel('Название машины').fill(name);
  await confirm.click();
  await expect(page).toHaveURL(/\/admin\/hosts$/);

  await page.getByText('Корзина', { exact: true }).click();
  const row = page.locator(`[data-host="${name}"]`);
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: 'Вернуть' }).click();
  await expect(row).toHaveCount(0);
  await page.getByText('Действующие', { exact: true }).click();
  await expect(page.locator(`[data-host="${name}"]`)).toBeVisible();
});

test('reissuing the token shows a new one and cuts the old; revoking cuts it off', async ({
  page,
}) => {
  const admin = await createAdmin();
  const host = addHost(uniq('tok'));
  await login(page, admin, `/hosts/${host.id}/settings`);
  await expect(page.getByTestId('token-state')).toHaveText('Токен действует.');
  await page.getByRole('button', { name: 'Перевыпустить токен' }).click();
  const fresh = (await page.getByTestId('token').textContent()) as string;
  expect(fresh).not.toBe(host.token);
  await expect(sendMetrics(host.token, `@ts ${nowSec()}\n@plugin a\na.value 1\n`)).rejects.toThrow(
    /401/,
  );
  await sendMetrics(fresh, `@ts ${nowSec()}\n@plugin a\na.value 1\n`);
  await page.getByRole('button', { name: 'Готово' }).click();

  await page.getByRole('button', { name: 'Отозвать токен' }).click();
  await expect(page.getByTestId('token-state')).toHaveText(
    'Токен отозван, агент не может присылать данные.',
  );
  await expect(sendMetrics(fresh, `@ts ${nowSec() + 1}\n@plugin a\na.value 1\n`)).rejects.toThrow(
    /401/,
  );
});

test('hide and show a graph; the hidden one is listed in the host settings', async ({ page }) => {
  const admin = await createAdmin();
  const host = addHost(uniq('hid'));
  await backfill(host.token, { count: 5 }, () => disk(GIB / 4));
  await login(page, admin, `/hosts/${host.id}/graphs/disk_root`);
  await page.getByRole('button', { name: 'Скрыть график' }).click();
  await expect(page.getByText('График скрыт:')).toBeVisible();

  await page.goto(`/hosts/${host.id}/settings`);
  await expect(page.getByText('Disk /')).toBeVisible();
  await page.getByRole('button', { name: 'Показать', exact: true }).click();
  await expect(page.getByText('Скрытых графиков нет.')).toBeVisible();
});

test('forgetting a graph asks first and returns to the host', async ({ page }) => {
  const admin = await createAdmin();
  const host = addHost(uniq('fg'));
  await backfill(host.token, { count: 5 }, () => disk(GIB / 4));
  await login(page, admin, `/hosts/${host.id}/graphs/disk_root`);
  await page.getByRole('button', { name: 'Забыть график' }).click();
  await expect(page.getByText('График исчезнет до следующего пакета')).toBeVisible();
  await page.getByRole('button', { name: 'Забыть', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/hosts/${host.id}\\?c=disk`));
});

test('threshold override, the plugin conditions beside it, and the way back', async ({ page }) => {
  const admin = await createAdmin();
  const call = await apiAs(admin);
  const host = addHost(uniq('thr'));
  await backfill(host.token, { count: 5 }, () => disk(GIB / 4));
  await login(page, admin, `/hosts/${host.id}/graphs/disk_root`);
  const critical = page.locator('[data-level="critical"]');
  await expect(critical.getByText('в плагине: >1Gi · из плагина')).toBeVisible();

  await critical.getByLabel('авария: пороги').fill('>2147483648, >3221225472');
  await critical.getByRole('button', { name: 'Сохранить' }).click();
  await expect(critical.getByText('в плагине: >1Gi · переопределён')).toBeVisible();
  await expect(page.locator('[data-field="used"]')).toContainText(
    'авария: >2Gi, >3Gi · переопределён',
  );

  // a concurrent change of the same field: keep mine over it
  const g = (await call('GET', `/hosts/${host.id}/graphs/disk_root`)) as {
    fields: { version: number }[];
  };
  await call(
    'PATCH',
    `/hosts/${host.id}/graphs/disk_root/fields/used`,
    { critical: ['>9'] },
    { 'if-match': `"${g.fields[0]?.version}"` },
  );
  await critical.getByLabel('авария: пороги').fill('>4294967296');
  await critical.getByRole('button', { name: 'Сохранить' }).click();
  await expect(page.getByTestId('conflict')).toBeVisible();
  await page.getByRole('button', { name: 'Оставить моё' }).click();
  await expect(page.locator('[data-field="used"]')).toContainText('авария: >4Gi · переопределён');

  await critical.getByRole('button', { name: 'Как в плагине' }).click();
  await expect(page.locator('[data-field="used"]')).toContainText('авария: >1Gi · из плагина');
});

test('a user sees no administration: no menu item, the screens are not found', async ({ page }) => {
  const admin = await createAdmin();
  const user = await createUser(admin);
  const host = addHost(uniq('ro'));
  const call = await apiAs(admin);
  const me = (await call('GET', '/users')) as { items: { id: number; email: string }[] };
  const uid = me.items.find((u) => u.email === user.email)?.id;
  await call('PUT', `/hosts/${host.id}/access/${uid}`, { categories: ['*'] });
  await backfill(host.token, { count: 5 }, () => disk(GIB / 4));

  await login(page, user, `/hosts/${host.id}/graphs/disk_root`);
  await expect(page.getByTestId('chart')).toBeVisible();
  await expect(page.getByTestId('graph-admin')).toHaveCount(0);
  await expect(page.getByLabel('авария: пороги')).toHaveCount(0);
  // the name is plain text; the way to the screens is the hamburger
  await expect(page.getByRole('button', { name: /Test User/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'Меню' }).click();
  await expect(page.getByRole('menuitem', { name: 'Профиль' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Машины' })).toHaveCount(0);
  await page.goto('/admin/hosts');
  await expect(page.getByText('Не найдено или нет доступа.')).toBeVisible();
});

test('thresholds in % and units: the hint names the max, a missing max blocks saving', async ({
  page,
}) => {
  const admin = await createAdmin();
  const host = addHost(uniq('pct'));
  const commit =
    `@plugin commit\ngraph commit\ntitle Commit\nvlabel bytes\ncategory system\nbase 1024\n` +
    `limit.label Limit\nlimit.value ${4 * GIB}\nused.value ${GIB}\nused.max limit\n`;
  await backfill(host.token, { count: 5 }, () => commit);
  await login(page, admin, `/hosts/${host.id}/graphs/commit`);
  const warning = page.locator('[data-field="used"] [data-level="warning"]');
  await expect(warning.getByTestId('percent-help')).toContainText(
    'Проценты: 80% — это 80% от Limit',
  );
  await warning.getByLabel('предупреждение: пороги').fill('>80%, <500M');
  await warning.getByRole('button', { name: 'Сохранить' }).click();
  await expect(page.locator('[data-field="used"]')).toContainText(
    'предупреждение: >80%, <500M · переопределён',
  );
  // two lines: 80% of the 4 GiB limit and 500M
  await expect(page.getByTestId('chart')).toHaveAttribute('data-thresholds', '2');

  // the limit field itself has no max: % is refused before anything is sent
  const limit = page.locator('[data-field="limit"] [data-level="warning"]');
  await limit.getByLabel('предупреждение: пороги').fill('>80%');
  await expect(limit).toContainText('нет известного максимума');
  await expect(limit.getByRole('button', { name: 'Сохранить' })).toBeDisabled();
});
