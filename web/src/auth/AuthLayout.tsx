import { Center, Paper, Stack, Title } from '@mantine/core';
import type { ReactNode } from 'react';
import { Logo } from '../ui/Logo.tsx';

/** A centered card for the pages outside the app frame (login, invite, password reset). */
export function AuthLayout({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Center mih="100dvh" p="md" style={{ alignItems: 'flex-start', paddingTop: '12vh' }}>
      <Paper withBorder p="lg" w="100%" maw={400}>
        <Stack>
          <div style={{ alignSelf: 'flex-start' }}>
            <Logo h={28} />
          </div>
          <Title order={2} size="h3">
            {title}
          </Title>
          {children}
        </Stack>
      </Paper>
    </Center>
  );
}
