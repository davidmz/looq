import { Button, Stack, Text } from '@mantine/core';
import { Link } from 'react-router';
import { useT } from '../i18n/i18n.tsx';

/** Unknown address, or an entity the user may not see (the server answers 404 for both). */
export function NotFound() {
  const t = useT();
  return (
    <Stack align="center" py="xl">
      <Text>{t.errors.notFound}</Text>
      <Button component={Link} to="/" variant="light">
        {t.nav.home}
      </Button>
    </Stack>
  );
}
