import { Auth0Provider, useAuth0 } from '@auth0/auth0-react';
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
      <section className="auth-card">
        <h1>AI News Digest</h1>
        {children}
      </section>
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
        <p role="status">Загрузка…</p>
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
        <div className="auth-options">
          {(error || loginError) && (
            <div className="ui-error" role="alert">
              <strong>Не удалось войти через Auth0.</strong>
              <div>{loginError ?? error?.message}</div>
            </div>
          )}
          <div className="auth-actions">
            <button className="primary-button" onClick={() => signIn(false)}>
              Войти
            </button>
            <button onClick={() => signIn(true)}>Зарегистрироваться</button>
          </div>
        </div>
      </AuthScreen>
    );
  }
  if (!profileReady) {
    return (
      <AuthScreen>
        {profileError ? (
          <div className="auth-options">
            <div className="ui-error" role="alert">
              <strong>Не удалось загрузить профиль.</strong>
              <div>{profileError}</div>
            </div>
            <div className="auth-actions">
              <button
                onClick={() => setProfileAttempt((attempt) => attempt + 1)}
              >
                Повторить
              </button>
              <button onClick={() => void signOut()}>Выйти</button>
            </div>
          </div>
        ) : (
          <p role="status">Загрузка профиля…</p>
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
        <p>Вход не настроен.</p>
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
