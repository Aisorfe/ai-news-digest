import { Inter_400Regular } from '@expo-google-fonts/inter/400Regular';
import { Inter_500Medium } from '@expo-google-fonts/inter/500Medium';
import { Inter_600SemiBold } from '@expo-google-fonts/inter/600SemiBold';
import { Inter_700Bold } from '@expo-google-fonts/inter/700Bold';
import { useFonts } from 'expo-font';
import Constants from 'expo-constants';
import { useEffect, useMemo, useState } from 'react';
import { Pressable, StatusBar, StyleSheet, Text, View } from 'react-native';
import { Auth0Provider, useAuth0 } from 'react-native-auth0';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { createApiFetch, ensureProfile } from '../../client/src/api';
import { MobileFeed } from './feed';
import { fonts, fontSizes } from './feed-ui';

type MobileConfig = {
  domain?: string;
  clientId?: string;
  audience?: string;
  apiBaseUrl?: string;
  customScheme?: string;
};

const config: MobileConfig = Constants.expoConfig?.extra ?? {};

function SessionScreen({
  audience,
  apiBaseUrl,
  customScheme,
}: Required<Pick<MobileConfig, 'audience' | 'apiBaseUrl' | 'customScheme'>>) {
  const { authorize, clearSession, getCredentials, user, isLoading } =
    useAuth0();
  const apiFetch = useMemo(
    () =>
      createApiFetch(async () => {
        const credentials = await getCredentials();
        if (!credentials?.accessToken) throw new Error('Войдите снова.');
        return credentials.accessToken;
      }, apiBaseUrl),
    [apiBaseUrl, getCredentials],
  );
  const subject = user?.sub;
  const [profileReady, setProfileReady] = useState<string>();
  const [profileError, setProfileError] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const [authError, setAuthError] = useState<string>();
  const [working, setWorking] = useState(false);

  useEffect(() => {
    setProfileReady(undefined);
    setProfileError(undefined);
    if (!subject) return;
    const controller = new AbortController();
    void ensureProfile(apiFetch, controller.signal).then(
      () => {
        if (!controller.signal.aborted) setProfileReady(subject);
      },
      (cause: unknown) => {
        if (!controller.signal.aborted) setProfileError(message(cause));
      },
    );
    return () => controller.abort();
  }, [apiFetch, attempt, subject]);

  async function runAuth(action: () => Promise<unknown>) {
    setWorking(true);
    setAuthError(undefined);
    try {
      await action();
    } catch (cause) {
      setAuthError(message(cause));
    } finally {
      setWorking(false);
    }
  }

  const signOut = () => void runAuth(() => clearSession({}, { customScheme }));

  if (subject && profileReady === subject && !isLoading) {
    return (
      <>
        {authError && <Text style={styles.error}>{authError}</Text>}
        <MobileFeed
          key={subject}
          subject={subject}
          apiFetch={apiFetch}
          onSignOut={signOut}
          name={user?.name || user?.email || 'Пользователь'}
        />
      </>
    );
  }

  return (
    <View style={styles.center}>
      <Text style={styles.title}>AI News Digest</Text>
      {isLoading || (subject && !profileError) ? (
        <Text style={styles.text}>Загрузка…</Text>
      ) : subject ? (
        <>
          <Text style={styles.error}>{profileError}</Text>
          <AuthButton
            title="Повторить"
            onPress={() => setAttempt((value) => value + 1)}
          />
          <AuthButton title="Выйти" onPress={signOut} disabled={working} />
        </>
      ) : (
        <AuthButton
          title="Войти"
          disabled={working}
          onPress={() =>
            void runAuth(() =>
              authorize(
                { audience, scope: 'openid profile email offline_access' },
                { customScheme },
              ),
            )
          }
        />
      )}
      {authError && <Text style={styles.error}>{authError}</Text>}
    </View>
  );
}

function AuthButton({
  title,
  onPress,
  disabled,
}: {
  title: string;
  onPress: () => void;
  disabled?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        (pressed || disabled) && styles.buttonDimmed,
      ]}
    >
      <Text style={styles.buttonText}>{title}</Text>
    </Pressable>
  );
}

function message(cause: unknown) {
  return cause instanceof Error ? cause.message : 'Повторите попытку.';
}

export function App() {
  const [fontsLoaded, fontError] = useFonts({
    Inter_400Regular,
    Inter_500Medium,
    Inter_600SemiBold,
    Inter_700Bold,
  });
  if (!fontsLoaded && !fontError) return <View style={styles.screen} />;
  const { domain, clientId, audience, apiBaseUrl, customScheme } = config;
  return (
    <SafeAreaProvider>
      <SafeAreaView style={styles.screen} edges={['top', 'left', 'right']}>
        <StatusBar barStyle="light-content" />
        {domain && clientId && audience && apiBaseUrl && customScheme ? (
          <Auth0Provider domain={domain} clientId={clientId}>
            <SessionScreen
              audience={audience}
              apiBaseUrl={apiBaseUrl}
              customScheme={customScheme}
            />
          </Auth0Provider>
        ) : (
          <View style={styles.center}>
            <Text style={styles.title}>AI News Digest</Text>
            <Text style={styles.text}>Заполните настройки Auth0 для iOS.</Text>
          </View>
        )}
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#121212' },
  center: { flex: 1, justifyContent: 'center', padding: 24, gap: 12 },
  title: {
    color: '#f5f5f5',
    fontSize: fontSizes.title,
    fontFamily: fonts.bold,
  },
  text: {
    color: '#d4d4d4',
    fontFamily: fonts.regular,
    fontSize: fontSizes.body,
  },
  button: { minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  buttonDimmed: { opacity: 0.6 },
  buttonText: {
    color: '#0a84ff',
    fontFamily: fonts.regular,
    fontSize: fontSizes.body,
  },
  error: {
    color: '#ff9a9a',
    fontFamily: fonts.regular,
    fontSize: fontSizes.body,
    paddingHorizontal: 16,
  },
});
