import { expect, test } from '@playwright/test';
import { addHost, apiAs, createAdmin, nowSec, packet, sendMetrics, uniq } from './hub.ts';
import { login } from './ui.ts';

const load = (value: number) =>
  `@plugin load\ngraph load\ntitle Load average\nload.label Load\nload.value ${value}\nload.warning >2\nload.critical >4\n`;

test('home lists hosts by group, colored by status, and the problems on top', async ({ page }) => {
  const admin = await createAdmin();
  const call = await apiAs(admin);
  const tag = uniq('h');
  const group = (await call('POST', '/groups', { name: `Prod ${tag}` })) as { id: string };
  const sick = addHost(`sick-${tag}`);
  const fine = addHost(`fine-${tag}`);
  addHost(`loose-${tag}`);
  for (const h of [sick, fine]) {
    const detail = (await call('GET', `/hosts/${h.id}`)) as { version: number };
    await call(
      'PATCH',
      `/hosts/${h.id}`,
      { groupId: group.id },
      { 'if-match': `"${detail.version}"` },
    );
  }
  await sendMetrics(sick.token, packet(nowSec(), load(9)));
  await sendMetrics(fine.token, packet(nowSec(), load(0.1)));

  await login(page, admin);
  const problems = page.getByRole('region', { name: 'Проблемы' });
  const sickRow = problems.getByRole('link', { name: new RegExp(`sick-${tag}`) });
  await expect(sickRow.getByText('Load average · Load = 9 (>4)')).toBeVisible();
  await expect(sickRow.getByText('авария')).toBeVisible();
  await expect(problems.getByText(`fine-${tag}`)).toHaveCount(0);

  const hosts = page.getByRole('region', { name: 'Машины' });
  await expect(hosts.getByText(`Prod ${tag}`)).toBeVisible();
  const fineRow = hosts.getByRole('link', { name: new RegExp(`fine-${tag}`) });
  await expect(fineRow.getByText('в порядке')).toBeVisible();
  // a host that never reported is listed too, grey, and the ungrouped ones sit under "Без группы"
  const looseRow = hosts.getByRole('link', { name: new RegExp(`loose-${tag}`) });
  await expect(looseRow.getByText('ещё не выходила на связь')).toBeVisible();
  await expect(hosts.getByText('Без группы')).toBeVisible();
  // rows are fingers wide
  const box = await fineRow.boundingBox();
  expect(box?.height).toBeGreaterThanOrEqual(44);
});

test('home refreshes by itself every 10 seconds', async ({ page }) => {
  const admin = await createAdmin();
  const name = uniq('poll');
  const host = addHost(name);
  await sendMetrics(host.token, packet(nowSec(), load(0.1)));
  await login(page, admin);
  const row = page.getByRole('link', { name: new RegExp(name) });
  await expect(row.getByText('в порядке')).toBeVisible();

  await sendMetrics(host.token, packet(nowSec() + 1, load(9)));
  const problem = page
    .getByRole('region', { name: 'Проблемы' })
    .getByRole('link', { name: new RegExp(name) });
  await expect(problem.getByText('авария')).toBeVisible({ timeout: 25_000 });
});

test('a host card marks an outdated Go agent but not a current or shell agent', async ({
  page,
}) => {
  await page.route('**/agent/latest', (route) =>
    route.fulfill({ status: 200, contentType: 'text/plain', body: '0.2.0\n' }),
  );
  const admin = await createAdmin();
  const oldName = uniq('old-agent');
  const currentName = uniq('current-agent');
  const shellName = uniq('shell-agent');
  const old = addHost(oldName);
  const current = addHost(currentName);
  const shell = addHost(shellName);
  await sendMetrics(old.token, packet(nowSec(), load(0.1)));
  await sendMetrics(
    current.token,
    packet(nowSec(), load(0.1)).replace('@version 0.1.0', '@version 0.2.0'),
  );
  await sendMetrics(
    shell.token,
    packet(nowSec(), load(0.1)).replace('@version 0.1.0', '@version 0.1.0-sh'),
  );

  await login(page, admin);
  const hosts = page.getByRole('region', { name: 'Машины' });
  const oldCard = hosts.getByRole('link', { name: new RegExp(oldName) });
  const currentCard = hosts.getByRole('link', { name: new RegExp(currentName) });
  const shellCard = hosts.getByRole('link', { name: new RegExp(shellName) });
  await expect(oldCard.getByText('агент 0.1.0, последняя версия 0.2.0')).toBeVisible();
  await expect(currentCard.getByText(/последняя версия/)).toHaveCount(0);
  await expect(shellCard.getByText(/последняя версия/)).toHaveCount(0);
});

test('a silent host is shown as down at the top of the problems', async ({ page }) => {
  test.setTimeout(90_000);
  const admin = await createAdmin();
  const name = uniq('quiet');
  const host = addHost(name);
  await sendMetrics(host.token, packet(nowSec(), load(0.1)));
  await login(page, admin);
  const problems = page.getByRole('region', { name: 'Проблемы' });
  const row = problems.getByRole('link', { name: new RegExp(name) });
  await expect(row).toHaveCount(0);
  await expect(row).toBeVisible({ timeout: 60_000 });
  await expect(row.getByText('Машина недоступна')).toBeVisible();
});

test('a user without hosts sees an empty home', async ({ page }) => {
  const admin = await createAdmin();
  await login(page, admin);
  await expect(page.getByRole('heading', { name: 'Машины' })).toBeVisible();
});

test('a problem row writes values and thresholds with the graph base', async ({ page }) => {
  const admin = await createAdmin();
  const name = uniq('bytes');
  const host = addHost(name);
  await sendMetrics(
    host.token,
    packet(
      nowSec(),
      '@plugin disk\ngraph disk_root\ntitle Disk /\nvlabel bytes\nbase 1024\nused.label Used\n' +
        'used.value 3221225472\nused.critical >2147483648\n',
    ),
  );
  await login(page, admin);
  const row = page
    .getByRole('region', { name: 'Проблемы' })
    .getByRole('link', { name: new RegExp(name) });
  await expect(row.getByText('Disk / · Used = 3Gi (>2Gi)')).toBeVisible({ timeout: 25_000 });
});

test('a host card shows the fullest disk of the last hour', async ({ page }) => {
  const admin = await createAdmin();
  const tag = uniq('h');
  const host = addHost(`disk-${tag}`);
  const df = '@plugin df\ngraph df\ncategory disk\nroot.value 40\ndata.value 70\n';
  await sendMetrics(host.token, packet(nowSec(), df));

  await login(page, admin);
  const row = page
    .getByRole('region', { name: 'Машины' })
    .getByRole('link', { name: new RegExp(`disk-${tag}`) });
  await expect(row.getByText('Диск 70%').filter({ visible: true })).toBeVisible();
  // no cpu graph, no cpu chart
  await expect(row.getByText(/CPU/)).toHaveCount(0);
});

test('host cards go in two columns on a wide screen and in one on a phone', async ({
  page,
}, info) => {
  const admin = await createAdmin();
  const call = await apiAs(admin);
  const tag = uniq('h');
  const group = (await call('POST', '/groups', { name: `Cols ${tag}` })) as { id: string };
  for (const name of [`a-${tag}`, `b-${tag}`]) {
    const h = addHost(name);
    const detail = (await call('GET', `/hosts/${h.id}`)) as { version: number };
    await call(
      'PATCH',
      `/hosts/${h.id}`,
      { groupId: group.id },
      { 'if-match': `"${detail.version}"` },
    );
  }
  await login(page, admin);
  const hosts = page.getByRole('region', { name: 'Машины' });
  const a = await hosts.getByRole('link', { name: new RegExp(`a-${tag}`) }).boundingBox();
  const b = await hosts.getByRole('link', { name: new RegExp(`b-${tag}`) }).boundingBox();
  if (!a || !b) throw new Error('no cards');
  if (info.project.name === 'desktop') {
    expect(b.y).toBe(a.y);
    expect(b.x).toBeGreaterThan(a.x + a.width - 1);
  } else {
    expect(b.y).toBeGreaterThanOrEqual(a.y + a.height);
  }
});
