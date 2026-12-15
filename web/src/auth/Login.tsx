import { Alert, Anchor, Button, PasswordInput, Stack, TextInput } from '@mantine/core';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { type SyntheticEvent, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { api, ok } from '../api/client.ts';
import { errorText, safeNext } from '../api/errors.ts';
import { useLocale, useT } from '../i18n/i18n.tsx';
import { AuthLayout } from './AuthLayout.tsx';

export function Login() {
  const t = useT();
  const { setLocale } = useLocale();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const login = useMutation({
    mutationFn: () => ok(api.POST('/api/v1/auth/login', { body: { email, password } })),
    onSuccess: (user) => {
      qc.setQueryData(['me'], user);
      setLocale(user.locale);
      navigate(safeNext(params.get('next')), { replace: true });
    },
  });
  const submit = (e: SyntheticEvent) => {
    e.preventDefault();
    login.mutate();
  };
  return (
    <AuthLayout title={t.auth.loginTitle}>
      <form onSubmit={submit}>
        <Stack>
          <TextInput
            label={t.auth.email}
            type="email"
            autoComplete="username"
            required
            value={email}
            onChange={(e) => setEmail(e.currentTarget.value)}
          />
          <PasswordInput
            label={t.auth.password}
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.currentTarget.value)}
          />
          {login.isError && (
            <Alert color="red" role="alert">
              {errorText(t, login.error)}
            </Alert>
          )}
          <Button type="submit" loading={login.isPending}>
            {t.auth.login}
          </Button>
          <Anchor component={Link} to="/forgot" ta="center" py="xs">
            {t.auth.forgot}
          </Anchor>
        </Stack>
      </form>
    </AuthLayout>
  );
}
