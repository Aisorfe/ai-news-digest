const scheme = 'ai-news-digest';
const domain = process.env.EXPO_PUBLIC_AUTH0_DOMAIN;

module.exports = {
  name: 'AI News Digest',
  slug: 'ai-news-digest',
  icon: './assets/app-icon.png',
  scheme,
  platforms: ['ios'],
  ios: { bundleIdentifier: 'org.ainewsdigest.mobile' },
  extra: {
    domain,
    clientId: process.env.EXPO_PUBLIC_AUTH0_CLIENT_ID,
    audience: process.env.EXPO_PUBLIC_AUTH0_AUDIENCE,
    apiBaseUrl:
      process.env.EXPO_PUBLIC_API_BASE_URL ??
      'https://ai-digest-5844.duckdns.org/api',
    customScheme: scheme,
  },
  plugins: [
    'expo-background-task',
    './with-local-notifications',
    [
      'expo-splash-screen',
      {
        backgroundColor: '#121212',
        image: './assets/splash-icon.png',
        imageWidth: 88,
      },
    ],
    ...(domain
      ? [['react-native-auth0', { domain, customScheme: scheme }]]
      : []),
  ],
};
