import { Alert, Anchor, Button, PasswordInput, Stack, Text, TextInput } from '@mantine/core';
import { useMutation } from '@tanstack/react-query';
import { type SyntheticEvent, useState } from 'react';
import { Link } from 'react-router';
import { api, ok } from '../api/client.ts';
import { errorText, fieldErrors } from '../api/errors.ts';
import { useServerInfo } from '../api/server-info.tsx';
import { useT } from '../i18n/i18n.tsx';
import { AuthLayout } from './AuthLayout.tsx';
import { useFragmentToken } from './useFragmentToken.ts';

const ToLogin = () => {
  const t = useT();
  return (
    <Anchor component={Link} to="/login" ta="center" py="xs">
      {t.auth.toLogin}
    </Anchor>
  );
};

/** Request a reset link by email. The answer never says whether the address exists. */
export function Forgot() {
  const t = useT();
  const mail = useServerInfo().data?.mail;
  const [email, setEmail] = useState('');
  const send = useMutation({
    mutationFn: () => ok(api.POST('/api/v1/auth/password-reset', { body: { email } })),
  });
  const submit = (e: SyntheticEvent) => {
    e.preventDefault();
    send.mutate();
  };
  return (
    <AuthLayout title={t.auth.forgotTitle}>
      <Stack>
        {!mail ? (
          <Alert color="yellow">{t.auth.forgotNoMail}</Alert>
        ) : send.isSuccess ? (
          <Alert color="green">{t.auth.forgotSent}</Alert>
        ) : (
          <form onSubmit={submit}>
            <Stack>
              <Text size="sm">{t.auth.forgotText}</Text>
              <TextInput
                label={t.auth.email}
                type="email"
                autoComplete="username"
                required
                value={email}
                onChange={(e) => setEmail(e.currentTarget.value)}
              />
              {send.isError && (
                <Alert color="red" role="alert">
                  {errorText(t, send.error)}
                </Alert>
              )}
              <Button type="submit" loading={send.isPending}>
                {t.auth.forgotSend}
              </Button>
            </Stack>
          </form>
        )}
        <ToLogin />
      </Stack>
    </AuthLayout>
  );
}

/** Set a new password by the link from the email (`/reset#<token>`). */
export function Reset() {
  const t = useT();
  const token = useFragmentToken();
  const [password, setPassword] = useState('');
  const confirm = useMutation({
    mutationFn: () =>
      ok(
        api.POST('/api/v1/auth/password-reset/confirm', {
          body: { token: token as string, password },
        }),
      ),
  });
  const submit = (e: SyntheticEvent) => {
    e.preventDefault();
    confirm.mutate();
  };
  const fields = fieldErrors(confirm.error);
  return (
    <AuthLayout title={t.auth.resetTitle}>
      <Stack>
        {token === null ? (
          <Alert color="red">{t.auth.resetMissing}</Alert>
        ) : confirm.isSuccess ? (
          <Alert color="green">{t.auth.resetDone}</Alert>
        ) : (
          <form onSubmit={submit}>
            <Stack>
              <PasswordInput
                label={t.auth.newPassword}
                autoComplete="new-password"
                required
                value={password}
                error={fields.password}
                onChange={(e) => setPassword(e.currentTarget.value)}
              />
              {confirm.isError && Object.keys(fields).length === 0 && (
                <Alert color="red" role="alert">
                  {errorText(t, confirm.error)}
                </Alert>
              )}
              <Button type="submit" loading={confirm.isPending}>
                {t.auth.resetSave}
              </Button>
            </Stack>
          </form>
        )}
        <ToLogin />
      </Stack>
    </AuthLayout>
  );
}
