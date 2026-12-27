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

API применяет миграции перед запуском. Воркер запускается после готовности API.
Внешние порты публикует только `web`. Изменения настроек Auth0 для клиента
вступают в силу после пересборки образа `web`.

Команда `docker compose --env-file .env.deploy down` сохраняет именованные тома,
включая `postgres_data`.

## Локальное ранжирование заголовков

Чтобы включить локальную регрессию с эмбеддингами, задайте в `.env.deploy`:

```dotenv
RSS_ARTICLE_RANKING_ENABLED=true
RSS_ARTICLE_RANKING_MODE=local
```

Пересоберите и пересоздайте воркер командой
`docker compose --env-file .env.deploy up -d --build worker`. Сборка локального
образа скачивает файлы энкодера и проверяет их контрольные суммы. В режиме
`llm` используется стандартный образ. Для новых тем и тем с изменившимися
критериями локальный режим использует LLM. Поле `source` в журнале
`topic_article_ranking` показывает фактический источник оценки.

Для запуска вне Docker установите зависимости из
`src/models/article-ranking-requirements.txt` в отдельную Python-среду. Укажите
путь к её интерпретатору в `RSS_ARTICLE_RANKING_PYTHON` и подготовьте энкодер
тем же интерпретатором:

```sh
python3 -B src/models/article_ranking_runtime.py \
  --encoder-dir src/models/article-ranking-encoder --download-encoder
```

## Проверка на VDS без домена

Укажите в `.env.deploy` на сервере:

```dotenv
WEB_ADDRESS=:80
WEB_BIND_ADDRESS=127.0.0.1
WEB_HTTP_PORT=18080
WEB_HTTPS_PORT=18443
```
