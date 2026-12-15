import { Alert, Button, Group } from '@mantine/core';
import { useT } from '../i18n/i18n.tsx';

/** "Changed meanwhile": keep my version over theirs, or take theirs and drop mine. */
export function Conflict({
  onKeepMine,
  onTakeTheirs,
}: {
  onKeepMine: () => void;
  onTakeTheirs: () => void;
}) {
  const t = useT();
  return (
    <Alert color="yellow" role="alert" data-testid="conflict">
      {t.manage.conflictText}
      <Group mt="xs" gap="xs">
        <Button size="sm" onClick={onKeepMine}>
          {t.common.keepMine}
        </Button>
        <Button size="sm" variant="light" onClick={onTakeTheirs}>
          {t.common.takeTheirs}
        </Button>
      </Group>
    </Alert>
  );
}
