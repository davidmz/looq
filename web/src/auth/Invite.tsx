import { Alert, Button, PasswordInput, Stack, Text, TextInput } from '@mantine/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, type SyntheticEvent, useState } from 'react';
import { useNavigate } from 'react-router';
import { api, ok } from '../api/client.ts';
import { errorText, fieldErrors } from '../api/errors.ts';
import { fmt } from '../i18n/format.ts';
import { useLocale, useT } from '../i18n/i18n.tsx';
import { AuthLayout } from './AuthLayout.tsx';
import { useFragmentToken } from './useFragmentToken.ts';

/** Accepting an invitation, including the first administrator's (that invite has no email). */
export function Invite() {
  const t = useT();
  const { locale } = useLocale();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const token = useFragmentToken();
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const check = useQuery({
    queryKey: ['invite', token],
    queryFn: () => ok(api.POST('/api/v1/auth/invite/check', { body: { token: token as string } })),
    enabled: token !== null,
    retry: false,
  });
  const accept = useMutation({
    mutationFn: () =>
      ok(
        api.POST('/api/v1/auth/invite/accept', {
          body: {
            token: token as string,
            name,
            password,
            locale,
            ...(check.data?.email === null ? { email } : {}),
          },
        }),
      ),
    onSuccess: (user) => {
      qc.setQueryData(['me'], user);
      navigate('/', { replace: true });
    },
  });
  const submit = (e: SyntheticEvent) => {
    e.preventDefault();
    accept.mutate();
  };

  let body: ReactNode = null;
  if (token === null) body = <Alert color="red">{t.auth.inviteMissing}</Alert>;
  else if (check.isError) body = <Alert color="red">{errorText(t, check.error)}</Alert>;
  else if (check.data) {
    const fields = fieldErrors(accept.error);
    const first = check.data.email === null;
    body = (
      <form onSubmit={submit}>
        <Stack>
          <Text size="sm">
            {first ? t.auth.inviteFirst : fmt(t.auth.inviteFor, { email: check.data.email ?? '' })}
          </Text>
          {first && (
            <TextInput
              label={t.auth.email}
              type="email"
              autoComplete="username"
              required
              value={email}
              error={fields.email}
              onChange={(e) => setEmail(e.currentTarget.value)}
            />
          )}
          <TextInput
            label={t.auth.name}
            autoComplete="name"
            required
            value={name}
            error={fields.name}
            onChange={(e) => setName(e.currentTarget.value)}
          />
          <PasswordInput
            label={t.auth.newPassword}
            autoComplete="new-password"
            required
            value={password}
            error={fields.password}
            onChange={(e) => setPassword(e.currentTarget.value)}
          />
          {accept.isError && Object.keys(fields).length === 0 && (
            <Alert color="red" role="alert">
              {errorText(t, accept.error)}
            </Alert>
          )}
          <Button type="submit" loading={accept.isPending}>
            {t.auth.inviteAccept}
          </Button>
        </Stack>
      </form>
    );
  }
  return <AuthLayout title={t.auth.inviteTitle}>{body}</AuthLayout>;
}
