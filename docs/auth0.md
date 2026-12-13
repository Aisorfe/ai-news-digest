# Регистрация через Auth0

## Настройка Auth0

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

Запустите `pnpm start:dev` и `pnpm --dir client dev`. Откройте `http://localhost:5173`: Vite использует этот порт и завершится с ошибкой, если он занят. После входа клиент получает access token и вызывает `POST /users/me`. Профиль в PostgreSQL создаётся по проверенным `iss` и `sub`. Профили Auth0 и `local-alice` имеют разные идентификаторы.

Для разработки с `local-alice` используйте `NODE_ENV=development` и `AUTH_MODE=mock` на API и `VITE_AUTH_MODE=mock` на клиенте.

При размещении статической сборки настройте прокси под тем же origin, чтобы `/api/*` направлялось в NestJS с удалением префикса `/api`. Адрес клиента также добавьте в настройки SPA в Auth0.

## Сохранение входа между вкладками

Временное решение на период локальной разработки — Auth0 SDK хранит токены
в `localStorage` и обновляет их через Refresh Token Rotation. Такое хранилище
доступно JavaScript страницы. При переходе на Auth0 Custom Domain с cookie
того же сайта верните хранение токенов в памяти.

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
в Action на этот Identifier. Имя claim должно совпадать с именем в NestJS.
После выхода и нового входа `POST /users/me` заполнит `users.email` у
существующего профиля, если Auth0 подтвердил email. Вход без подтверждённого
email сохраняется, а уже записанный адрес при отсутствии claim не затирается.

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
Allow Offline Access для API. В приложении используется тот же профиль,
который сервер определяет по `iss` и `sub`.

На macOS с Xcode и CocoaPods установите зависимости и запустите development build:

```sh
pnpm --dir mobile install --frozen-lockfile
pnpm --dir mobile exec expo prebuild --platform ios --no-install
pnpm --dir mobile ios
```

Для следующих правок React Native запускайте только Metro командой
`pnpm --dir mobile start` и открывайте установленную Debug-сборку. В симуляторе
можно запускать Metro с флагом `--localhost`. Изменения интерфейса и TypeScript
подхватывает Fast Refresh. Повторная сборка нужна при изменении нативных
зависимостей, иконки или настроек, которые входят в iOS-приложение.

Первый экран после входа показывает ленту. В верхней части экрана можно
переключить тему. Источники открываются из карточки события. Запросы к профилю,
темам и ленте используют общий модуль `client/src/api.ts`.
