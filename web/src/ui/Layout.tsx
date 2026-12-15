import { Anchor, AppShell, Container, Divider, Group, Text } from '@mantine/core';
import type { ReactNode } from 'react';
import { Link, Outlet } from 'react-router';
import { Logo } from './Logo.tsx';

/** Page frame: a header with the logo and a slot for the user menu, content below. */
export function Layout({ menu }: { menu?: ReactNode }) {
  return (
    <AppShell header={{ height: 56 }} padding="md">
      <AppShell.Header
        px="md"
        style={{ paddingTop: 'env(safe-area-inset-top)', backgroundColor: 'var(--looq-card-bg)' }}
      >
        <Container size="lg" h="100%" p={0}>
          <Group h="100%" justify="space-between" wrap="nowrap">
            <Link to="/" className="tap" aria-label="Looq">
              <Logo />
            </Link>
            {menu}
          </Group>
        </Container>
      </AppShell.Header>
      <AppShell.Main>
        <Container size="lg" p={0}>
          <Outlet />
          <Divider mt="xl" mb="sm" />
          <Text component="footer" size="xs" c="dimmed" pb="sm" ta="right">
            <Anchor
              href="https://github.com/davidmz/looq"
              target="_blank"
              rel="noopener noreferrer"
              c="dimmed"
              size="xs"
            >
              GitHub
            </Anchor>
            {' · '}
            <Anchor
              href="https://db-ip.com"
              target="_blank"
              rel="noopener noreferrer"
              c="dimmed"
              size="xs"
            >
              IP Geolocation by DB-IP
            </Anchor>
          </Text>
        </Container>
      </AppShell.Main>
    </AppShell>
  );
}
