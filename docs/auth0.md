# Настройка Auth0

## Веб-приложение

1. Откройте настройки **Single Page Application**.
2. В разделе **APIs** зарегистрируйте API с алгоритмом **RS256**. Для новой настройки используйте **Identifier** `https://api.ai-news-digest.example`. Если API уже создан с другим Identifier, скопируйте его в `AUTH0_AUDIENCE` и `VITE_AUTH0_AUDIENCE`.
3. Для SPA добавьте `http://localhost:5173` в **Allowed Callback URLs**, **Allowed Logout URLs** и **Allowed Web Origins**, затем сохраните настройки.
4. Включите для SPA подключение Auth0 Database с регистрацией по email и паролю.

## Запуск локально

В корневом `.env` задайте:

```dotenv
AUTH_MODE=auth0
AUTH0_DOMAIN=your-tenant.auth0.com
AUTH0_AUDIENCE=https://api.ai-news-digest.example
```

В `client/.env` или `client/.env.local` задайте:

```dotenv
VITE_AUTH_MODE=auth0
VITE_AUTH0_DOMAIN=your-tenant.auth0.com
VITE_AUTH0_CLIENT_ID=your-spa-client-id
VITE_AUTH0_AUDIENCE=https://api.ai-news-digest.example
```

`AUTH0_DOMAIN` и `VITE_AUTH0_DOMAIN` — имя хоста без протокола и пути.
Client ID и API Identifier — публичные настройки SPA. Для этой схемы секрет клиента не требуется.

Для локальной проверки запустите `pnpm start:dev` и `pnpm --dir client dev`.
Откройте `http://localhost:5173` и войдите через Auth0.

Для деплоя через Docker Compose задайте параметры Auth0 в `.env.deploy` по
[инструкции по деплою](deploy.md) и добавьте внешний адрес клиента в настройки
SPA в Auth0. При отдельном размещении статической сборки настройте прокси под
тем же origin, чтобы `/api/*` направлялось в NestJS с удалением префикса `/api`.

## Обновление токенов

В Auth0 Dashboard включите **Refresh Token Rotation** в настройках SPA
и **Allow Offline Access** в настройках API. Затем выйдите из приложения и
войдите снова, чтобы получить refresh token для новой сессии.

## Подтверждённый email

В Auth0 Dashboard откройте **Actions → Triggers → post-login**. Создайте
пользовательский Action для этого триггера, вставьте код и нажмите **Deploy**.
Добавьте Action в поток **post-login** и нажмите **Apply**.

```js
exports.onExecutePostLogin = async (event, api) => {
  const audience = 'https://api.ai-news-digest.example';
  const email = event.user.email;
  if (
    event.resource_server?.identifier === audience &&
    event.user.email_verified === true &&
    typeof email === 'string' &&
    email.trim()
  ) {
    api.accessToken.setCustomClaim(
      'https://api.ai-news-digest.example/verified_email',
      email.trim(),
    );
  }
};
```

Если API зарегистрирован с другим Identifier, замените значение `audience`
в Action на этот Identifier. Имя claim должно совпадать с именем в NestJS. Чтобы проверить настройку,
выйдите из приложения и войдите снова с подтверждённым email.

## iOS через Expo

В том же Auth0 tenant создайте приложение типа **Native**. Включите то же
подключение пользователей и задайте тот же API audience, что для веб-клиента.
Для приложения укажите этот адрес в **Allowed Callback URLs** и **Allowed Logout URLs**:

```text
ai-news-digest://YOUR_AUTH0_DOMAIN/ios/org.ainewsdigest.mobile/callback
```

Скопируйте `mobile/.env.example` в `mobile/.env.local` и заполните
`EXPO_PUBLIC_AUTH0_DOMAIN`, `EXPO_PUBLIC_AUTH0_CLIENT_ID` и
`EXPO_PUBLIC_AUTH0_AUDIENCE`. Используйте Client ID Native-приложения. Для
сохранения входа включите Refresh Token Rotation для Native-приложения и
Allow Offline Access для API.
