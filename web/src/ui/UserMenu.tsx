import { ActionIcon, Group, Menu, Text, useMantineColorScheme } from '@mantine/core';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { api, ifMatch, ok } from '../api/client.ts';
import { useIsAdmin, useLogout, useMe } from '../auth/me.tsx';
import { type Locale, useLocale, useT } from '../i18n/i18n.tsx';
import { AutoThemeIcon, CloseIcon, MenuIcon, MoonIcon, SunIcon } from './icons.tsx';

const NEXT_SCHEME = { auto: 'light', light: 'dark', dark: 'auto' } as const;

/** The header: user name, quick language/theme toggles, and navigation menu. */
export function UserMenu() {
  const t = useT();
  const { locale, setLocale } = useLocale();
  const { colorScheme, setColorScheme } = useMantineColorScheme();
  const qc = useQueryClient();
  const me = useMe().data;
  const admin = useIsAdmin();
  const navigate = useNavigate();
  const logout = useLogout();
  const [opened, setOpened] = useState(false);
  const saveLocale = useMutation({
    mutationFn: (next: Locale) =>
      ok(
        api.PATCH('/api/v1/me', {
          params: { header: ifMatch(me?.version ?? 0) },
          body: { locale: next },
        }),
      ),
    onSuccess: (saved) => qc.setQueryData(['me'], saved),
    onError: () => qc.invalidateQueries({ queryKey: ['me'] }),
  });
  const toggleLocale = () => {
    const next: Locale = locale === 'ru' ? 'en' : 'ru';
    setLocale(next);
    if (me) saveLocale.mutate(next);
  };
  return (
    <Group gap={4} wrap="nowrap">
      {me?.name && (
        <Text
          component={Link}
          to="/profile"
          size="sm"
          fw={500}
          c="dimmed"
          truncate
          maw={160}
          className="tap"
          style={{ paddingInline: 6 }}
        >
          {me.name}
        </Text>
      )}
      <ActionIcon
        variant="subtle"
        color="gray"
        onClick={toggleLocale}
        aria-label={t.me.language}
        title={t.me.language}
      >
        <Text span size="xs" fw={600}>
          {locale.toUpperCase()}
        </Text>
      </ActionIcon>
      <ActionIcon
        variant="subtle"
        color="gray"
        onClick={() => setColorScheme(NEXT_SCHEME[colorScheme])}
        aria-label={t.me.theme}
        title={`${t.me.theme}: ${
          colorScheme === 'auto'
            ? t.me.themeAuto
            : colorScheme === 'light'
              ? t.me.themeLight
              : t.me.themeDark
        }`}
      >
        {colorScheme === 'auto' ? (
          <AutoThemeIcon />
        ) : colorScheme === 'light' ? (
          <SunIcon />
        ) : (
          <MoonIcon />
        )}
      </ActionIcon>
      <Menu position="bottom-end" width={220} opened={opened} onChange={setOpened}>
        <Menu.Target>
          <ActionIcon variant="subtle" color="gray" aria-label={t.nav.menu}>
            {opened ? <CloseIcon /> : <MenuIcon />}
          </ActionIcon>
        </Menu.Target>
        <Menu.Dropdown>
          <Menu.Item component={Link} to="/profile">
            {t.nav.profile}
          </Menu.Item>
          {admin && (
            <>
              <Menu.Item component={Link} to="/admin/hosts">
                {t.nav.hosts}
              </Menu.Item>
              <Menu.Item component={Link} to="/admin/groups">
                {t.nav.groups}
              </Menu.Item>
              <Menu.Item component={Link} to="/admin/users">
                {t.nav.users}
              </Menu.Item>
              <Menu.Item component={Link} to="/admin/system">
                {t.nav.system}
              </Menu.Item>
              <Menu.Item component={Link} to="/admin/journal">
                {t.nav.journal}
              </Menu.Item>
            </>
          )}
          <Menu.Divider />
          <Menu.Item
            color="red"
            disabled={logout.isPending}
            onClick={() => logout.mutate(undefined, { onSettled: () => navigate('/login') })}
          >
            {t.nav.logout}
          </Menu.Item>
        </Menu.Dropdown>
      </Menu>
    </Group>
  );
}
