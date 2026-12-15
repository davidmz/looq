import { Button, Center, Loader, Stack, Text } from '@mantine/core';

export function FullScreenLoader() {
  return (
    <Center mih="100dvh">
      <Loader />
    </Center>
  );
}

export function FullScreenMessage({
  text,
  action,
  onAction,
}: {
  text: string;
  action?: string;
  onAction?: () => void;
}) {
  return (
    <Center mih="100dvh" p="md">
      <Stack align="center">
        <Text ta="center">{text}</Text>
        {action && (
          <Button size="md" onClick={onAction}>
            {action}
          </Button>
        )}
      </Stack>
    </Center>
  );
}
