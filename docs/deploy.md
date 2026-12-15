# Деплой через Docker Compose

## Настройка

Скопируйте `.env.deploy.example` в `.env.deploy` и заполните значения:

- `POSTGRES_PASSWORD` — пароль PostgreSQL. Для нового тома сгенерируйте
  URL-безопасный пароль через `openssl rand -hex 32`. При использовании
  существующего тома укажите текущие параметры подключения.
- `AUTH0_DOMAIN`, `AUTH0_CLIENT_ID`, `AUTH0_AUDIENCE` — домен tenant, Client ID
  SPA и Identifier API. Эти публичные параметры встраиваются в сборку клиента.
- `ROUTERAI_API_KEY` — ключ генерации поисковых запросов и обработки новостей.
- `WEB_ADDRESS` — публичное DNS-имя, например `digest.example.com`. Укажите DNS
  сервера и обеспечьте доступ к портам 80 и 443 для автоматического HTTPS Caddy.
  Для локальной проверки можно оставить `:80` и открыть `http://localhost`.
  Добавьте внешний origin клиента в настройки callback, logout и web origins
  в Auth0.

## Запуск

Если переиспользуете том прежнего сервиса `postgres`, остановите старый
контейнер перед запуском `db`. Для уже инициализированного тома пароль и имя
пользователя берутся из его текущей конфигурации.

```sh
docker compose --env-file .env.deploy up -d --build --wait
docker compose --env-file .env.deploy ps
docker compose --env-file .env.deploy logs -f api worker
```

API применяет миграции перед запуском. Воркер запускается в одном экземпляре
после готовности API. Caddy обслуживает React и перенаправляет `/api/*` в NestJS
с удалением префикса `/api`. Внешние порты публикует только `web`. PostgreSQL
доступен контейнерам по адресу `db:5432`, а его данные сохраняются в
`postgres_data`.

В образе используется HTTP-извлечение статей. Браузерный режим Puppeteer
отключён в Compose, поэтому `ARTICLE_BROWSER_TIMEOUT_MS` и
`ARTICLE_RENDER_TIMEOUT_MS` сейчас не влияют на обработку. Порог
`ARTICLE_MIN_WORDS`, таймауты HTTP и Google News, настройки RSS и лимиты
воркера можно менять в `.env.deploy`. Они перечислены в шаблоне.
Настройки Auth0 на клиенте обновляются при пересборке
образа `web`.

Чтобы включить отбор статей перед скачиванием и саммаризацией, задайте
`RSS_ARTICLE_RANKING_ENABLED=true`. Воркер собирает свежие статьи из всех RSS-запросов
темы по отдельному расписанию `RSS_ARTICLE_RANKING_INTERVAL_MS` (по умолчанию один час).
`RSS_ARTICLE_RANKING_MIN_LIMIT` задаёт нижнюю границу лимита отбора (по умолчанию 3).
Лимит ограничен размером пачки, и модель может выбрать меньше статей.
В логах `topic_article_ranking` содержит числа новых и отобранных статей и готовых
саммаризаций, а `article_llm_call` содержит расход токенов по этапам, если его
вернул провайдер.

Запрос `GET /worker/status?from=2026-01-01T00:00:00Z&to=2026-01-02T00:00:00Z`
с токеном API добавляет к статусу поле `llmUsage`. Начало периода включается,
конец исключается. Ответ суммирует вызовы и токены ранжирования, саммаризации, генерации темы,
сопоставления статьи с событием и события с темой, а также эмбеддингов
из таблицы PostgreSQL `llm_usage`. `callsWithoutUsage` считает вызовы без общего
числа токенов. История начинается с момента развёртывания записи в БД.

Для доступа к PostgreSQL с хоста используйте:

```sh
docker compose --env-file .env.deploy exec db psql -U postgres -d ai_news_digest
```

Обычный `docker compose --env-file .env.deploy down` сохраняет именованные тома.

## Проверка на VDS без домена

Укажите в `.env.deploy` на сервере:

```dotenv
WEB_ADDRESS=:80
WEB_BIND_ADDRESS=127.0.0.1
WEB_HTTP_PORT=18080
WEB_HTTPS_PORT=18443
```

После запуска Compose откройте туннель с компьютера:

```sh
ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:5173:127.0.0.1:18080 user@SERVER_IP
```

Откройте `http://localhost:5173`. Этот адрес должен быть разрешён в Auth0
для callback, logout и web origins.
