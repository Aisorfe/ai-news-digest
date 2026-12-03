import { Auth0Provider, useAuth0 } from '@auth0/auth0-react';
import { Alert, Button, Card, Space, Spin, Typography } from 'antd';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { createApiFetch } from './api';
import { SessionContext } from './session';
import { Feed } from './feed';

const mockSession = {
  apiFetch: createApiFetch(async () => 'local-alice'),
  name: 'local-alice',
  preferenceScope: 'mock:local-alice',
};

function AuthScreen({ children }: { children: ReactNode }) {
  return (
    <main className="auth-screen">
      <Card className="auth-card">
        <Typography.Title level={1}>AI News Digest</Typography.Title>
        {children}
      </Card>
    </main>
  );
}

function Auth0Feed() {
  const {
    isLoading,
    isAuthenticated,
    user,
    error,
    loginWithRedirect,
    getAccessTokenSilently,
    logout,
  } = useAuth0();
  const apiFetch = useMemo(
    () =>
      createApiFetch(async () => {
        const token = await getAccessTokenSilently();
        if (!token) throw new Error('Auth0 did not issue an access token');
        return token;
      }),
    [getAccessTokenSilently],
  );
  const [profileReady, setProfileReady] = useState(false);
  const [profileAttempt, setProfileAttempt] = useState(0);
  const [profileError, setProfileError] = useState<string>();
  const [loginError, setLoginError] = useState<string>();

  useEffect(() => {
    if (!isAuthenticated) return;
    const controller = new AbortController();
    setProfileReady(false);
    setProfileError(undefined);
    void apiFetch('/users/me', { method: 'POST', signal: controller.signal })
      .then((response) => {
        if (!response.ok)
          throw new Error(`Запрос профиля вернул HTTP ${response.status}.`);
        if (!controller.signal.aborted) setProfileReady(true);
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) {
          setProfileError(
            cause instanceof Error ? cause.message : 'Повторите попытку.',
          );
        }
      });
    return () => controller.abort();
  }, [apiFetch, isAuthenticated, user?.sub, profileAttempt]);

  const signOut = () =>
    logout({ logoutParams: { returnTo: window.location.origin } });
  if (isLoading)
    return (
      <AuthScreen>
        <Spin aria-label="Загрузка" />
      </AuthScreen>
    );
  if (!isAuthenticated) {
    const signIn = (signup: boolean) => {
      setLoginError(undefined);
      void loginWithRedirect(
        signup ? { authorizationParams: { screen_hint: 'signup' } } : undefined,
      ).catch((cause: unknown) =>
        setLoginError(
          cause instanceof Error ? cause.message : 'Повторите попытку.',
        ),
      );
    };
    return (
      <AuthScreen>
        <Space orientation="vertical" align="start">
          {(error || loginError) && (
            <Alert
              type="error"
              title="Не удалось войти через Auth0."
              description={loginError ?? error?.message}
            />
          )}
          <Space wrap>
            <Button type="primary" onClick={() => signIn(false)}>
              Войти
            </Button>
            <Button onClick={() => signIn(true)}>Зарегистрироваться</Button>
          </Space>
        </Space>
      </AuthScreen>
    );
  }
  if (!profileReady) {
    return (
      <AuthScreen>
        {profileError ? (
          <Space orientation="vertical" align="start">
            <Alert
              type="error"
              title="Не удалось загрузить профиль."
              description={profileError}
            />
            <Space>
              <Button
                onClick={() => setProfileAttempt((attempt) => attempt + 1)}
              >
                Повторить
              </Button>
              <Button onClick={() => void signOut()}>Выйти</Button>
            </Space>
          </Space>
        ) : (
          <Spin aria-label="Загрузка профиля" />
        )}
      </AuthScreen>
    );
  }

  return (
    <SessionContext.Provider
      value={{
        apiFetch,
        name: user?.name || user?.email || 'Пользователь',
        preferenceScope: user?.sub ? `auth0:${user.sub}` : '',
        logout: signOut,
      }}
    >
      <Feed key={user?.sub} />
    </SessionContext.Provider>
  );
}

export function AuthenticatedApp() {
  const mode =
    import.meta.env.VITE_AUTH_MODE ??
    (import.meta.env.DEV ? 'mock' : 'disabled');
  if (mode === 'mock') {
    return (
      <SessionContext.Provider value={mockSession}>
        <Feed />
      </SessionContext.Provider>
    );
  }

  const domain = import.meta.env.VITE_AUTH0_DOMAIN;
  const clientId = import.meta.env.VITE_AUTH0_CLIENT_ID;
  const audience = import.meta.env.VITE_AUTH0_AUDIENCE;
  if (mode !== 'auth0' || !domain || !clientId || !audience) {
    return (
      <AuthScreen>
        <Alert type="info" title="Вход не настроен." />
      </AuthScreen>
    );
  }
  // Temporary until Auth0 can restore the session using same-site cookies.
  return (
    <Auth0Provider
      domain={domain}
      clientId={clientId}
      cacheLocation="localstorage"
      useRefreshTokens
      authorizationParams={{ redirect_uri: window.location.origin, audience }}
    >
      <Auth0Feed />
    </Auth0Provider>
  );
}
