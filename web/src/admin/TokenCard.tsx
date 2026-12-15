import { Alert, Button, Code, CopyButton, Group, Stack, Text } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api, ok } from '../api/client.ts';
import { errorText } from '../api/errors.ts';
import { useT } from '../i18n/i18n.tsx';
import {
  debianCommand,
  installInstructions,
  OSES,
  type Os,
  updateCommand,
  windowsCommand,
  windowsUpdateCommand,
} from './install.ts';

function Copy({ value, label }: { value: string; label: string }) {
  const t = useT();
  return (
    <CopyButton value={value}>
      {({ copied, copy }) => (
        <Button
          variant="light"
          size="sm"
          onClick={copy}
          aria-label={label}
          style={{ flex: 'none' }}
        >
          {copied ? t.manage.copied : t.manage.copy}
        </Button>
      )}
    </CopyButton>
  );
}

/** A command to copy, with its caption and a note. */
function CommandBlock(props: { title: string; command: string; note: string; testId: string }) {
  const t = useT();
  return (
    <Stack gap="xs">
      <Text fw={600}>{props.title}</Text>
      <Code block data-testid={props.testId} style={{ overflowX: 'auto' }}>
        {props.command}
      </Code>
      <Group justify="space-between" align="flex-start" gap="xs">
        <Text size="xs" c="dimmed" style={{ flex: 1, minWidth: 160 }}>
          {props.note}
        </Text>
        <Copy value={props.command} label={`${t.manage.copy}: ${props.title}`} />
      </Group>
    </Stack>
  );
}

/** Update of an installed agent: no code, so the host keeps its token. */
export function UpdateCommand() {
  const t = useT();
  const hub = location.origin;
  return (
    <Stack gap="sm">
      <CommandBlock
        title={t.manage.updateAgent}
        command={updateCommand(hub)}
        note={t.manage.updateAgentNote}
        testId="update-command"
      />
      <CommandBlock
        title={t.manage.updateAgentWindows}
        command={windowsUpdateCommand(hub)}
        note={t.manage.updateAgentWindowsNote}
        testId="update-command-windows"
      />
    </Stack>
  );
}

/** A freshly issued agent token (shown once) with ready installation steps per system. */
export function TokenCard({ token, hostId }: { token: string; hostId: string }) {
  const t = useT();
  const [os, setOs] = useState<Os>('linux');
  const steps = installInstructions(os, location.origin, token);
  // Asking for the command makes a one-time code, and spending it on the host issues a new token:
  // one code per opening of the card, shared by the Linux and Windows tabs.
  const code = useQuery({
    queryKey: ['enroll', hostId],
    queryFn: () => ok(api.POST('/api/v1/hosts/{id}/enroll', { params: { path: { id: hostId } } })),
    enabled: os === 'linux' || os === 'windows',
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const oneLiner =
    (os === 'linux' || os === 'windows') && code.data
      ? {
          linux: debianCommand(location.origin, code.data.code),
          windows: windowsCommand(location.origin, code.data.code),
        }[os]
      : null;
  return (
    <Stack gap="sm" data-testid="token-card">
      <Alert color="yellow">{t.manage.tokenOnce}</Alert>
      <Text fw={600}>{t.manage.tokenTitle}</Text>
      <Group gap="xs" wrap="nowrap" align="flex-start">
        <Code data-testid="token" style={{ overflowWrap: 'anywhere', flex: 1 }}>
          {token}
        </Code>
        <Copy value={token} label={`${t.manage.copy}: ${t.manage.tokenTitle}`} />
      </Group>
      <Text fw={600}>{t.manage.install}</Text>
      <Group gap="xs">
        {OSES.map((o) => (
          <Button
            key={o}
            variant={o === os ? 'filled' : 'light'}
            aria-pressed={o === os}
            onClick={() => setOs(o)}
          >
            {t.manage.installTabs[o]}
          </Button>
        ))}
      </Group>
      {(os === 'linux' || os === 'windows') && code.error && (
        <Alert color="red">{errorText(t, code.error)}</Alert>
      )}
      {oneLiner && (
        <>
          <CommandBlock
            title={os === 'linux' ? t.manage.installDebian : t.manage.installWindows}
            command={oneLiner}
            note={os === 'linux' ? t.manage.installDebianNote : t.manage.installWindowsNote}
            testId="install-oneliner"
          />
          <Text fw={600}>{os === 'linux' ? t.manage.installOther : t.manage.installOffline}</Text>
        </>
      )}
      <Code block data-testid="install-steps" style={{ overflowX: 'auto' }}>
        {steps}
      </Code>
      <Group justify="space-between" align="flex-start" gap="xs">
        <Text size="xs" c="dimmed" style={{ flex: 1, minWidth: 160 }}>
          {t.manage.installNote}
        </Text>
        <Copy value={steps} label={`${t.manage.copy}: ${t.manage.install}`} />
      </Group>
    </Stack>
  );
}
