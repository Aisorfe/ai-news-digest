# AI News Digest

NestJS + PostgreSQL + Drizzle backend with an initial database schema.
Includes a users module with optional local authentication for development and tests.

## Getting started

Requirements: Node.js 22.13+ and Docker with Compose.

```sh
pnpm install
cp .env.example .env
pnpm db:up
pnpm db:migrate
pnpm start:dev
```

The API listens on `http://localhost:3000`. `GET /` returns:

```json
{ "name": "AI News Digest" }
```

PostgreSQL with pgvector runs on localhost:5433 with local development credentials in
`compose.yaml`. Set `DATABASE_URL` in `.env` to use another database.
The application checks the database connection at startup and closes its pool
on shutdown.

## Database

The initial migration in `drizzle/0000_init_ai_news_digest.sql` is based on
the supplied `001_init_ai_news_digest.sql`. It creates the `vector` extension
and 12 tables, preserving the supplied columns, constraints, relationships,
and indexes. Drizzle manages the migration transaction and records its application.

The database must be empty before the first migration. For an external PostgreSQL
instance, install pgvector on the server and ensure the migration role can create
the extension. The Compose image already includes pgvector.

`pnpm db:migrate` uses the Drizzle ORM migrator and prints nested connection
errors that the Drizzle Kit CLI may hide. If PostgreSQL is unavailable, run
`pnpm db:up` first and check `DATABASE_URL`. Inspect the local database with
`docker compose ps` and `docker compose logs postgres`.

Table definitions live in `src/database/schema.ts`. After schema changes, generate
and apply migrations:

```sh
pnpm db:generate
pnpm db:migrate
```

Commit generated migrations and their metadata from `drizzle/` alongside schema changes.
Embedding columns use dimensionless `vector` until an embedding model is chosen.
Inject `DatabaseService` to access the typed Drizzle client through `.db`;
import `DatabaseModule` in modules that need it.

```sh
pnpm db:studio # Open Drizzle Studio
pnpm db:down   # Stop PostgreSQL; preserve its data volume
```

## Development

```sh
pnpm typecheck
pnpm format:check
pnpm build
pnpm test
pnpm start:prod
```

`start:prod` runs the compiled app after a build. Provide `DATABASE_URL` and
optionally `PORT` (default: 3000) through the environment or `.env`.

## Модуль пользователей

`UsersModule` подключён к приложению. `GET /users/me` и `POST /users/me` находят или
создают профиль, `PATCH /users/me` сохраняет предпочтение длины саммари.
POST возвращает `200` и при создании, и при повторном запросе. Идентичность из тела
и query игнорируется. По умолчанию (`AUTH_MODE=disabled`) все три маршрута возвращают `401`.

### Локальная аутентификация

Для локальной проверки запустите приложение с явными настройками:

```sh
NODE_ENV=development AUTH_MODE=mock TOPIC_GENERATOR_MODE=mock pnpm start:dev
```

Либо задайте `NODE_ENV=development` и `AUTH_MODE=mock` в локальном `.env`.
В `.env.example` режим выключен. Mock разрешён только при точном значении
`NODE_ENV=development` или `test`. В любой другой среде, включая отсутствующий
`NODE_ENV`, `AUTH_MODE=mock` завершает запуск с ошибкой.

Токен `local-alice` соответствует `{ iss: "local-dev", sub: "alice" }`,
`local-bob` — `{ iss: "local-dev", sub: "bob" }`. Email не задаётся.
Отсутствующий, неизвестный токен или другой способ авторизации получает `401`.

```sh
curl -X POST http://localhost:3000/users/me -H 'Authorization: Bearer local-alice'
curl -X POST http://localhost:3000/users/me -H 'Authorization: Bearer local-alice'
curl -X PATCH http://localhost:3000/users/me \
  -H 'Authorization: Bearer local-alice' \
  -H 'Content-Type: application/json' -d '{"summaryLength":"short"}'
curl http://localhost:3000/users/me -H 'Authorization: Bearer local-alice'
curl -X POST http://localhost:3000/users/me -H 'Authorization: Bearer local-bob'
curl http://localhost:3000/users/me
```

Первые два запроса возвращают один ID Alice. После PATCH её настройка — `short`,
у Bob отдельный ID и значение `standard`. Последний запрос получает `401`.

### Подключение внешней аутентификации

Аутентификация вынесена в `AuthModule`. Общий тип `AuthenticatedUser` определён в
`src/auth/authenticated-user.ts`. Для внешнего входа замените auth-провайдеры
и конфигурацию в `src/auth/`; `UsersModule` менять не требуется.
Метод адаптера `authenticate(context)` должен проверять
токен или сессию либо читать уже проверенный контекст auth guard и возвращать
`{ iss, sub, email? }`. Для OIDC нужны доверенный issuer, audience приложения и
проверка подписи, срока действия и допустимого алгоритма токена. Не принимайте
идентичность из тела, query, произвольных заголовков или JWT без проверки подписи.
Если адаптеру нужны провайдеры внешней интеграции, импортируйте её модуль в `AuthModule`.
При отказе аутентификации адаптер должен выбрасывать `UnauthorizedException`.
Общий `AuthGuard` передаёт идентичность контроллеру через внутренний контекст запроса.

Успешный ответ всех трёх маршрутов — обычный JSON:

```json
{
  "id": "0190b6bc-061e-4000-8000-000000000001",
  "email": "user@example.com",
  "summaryLength": "standard",
  "createdAt": "2026-01-01T00:00:00.000Z",
  "updatedAt": "2026-01-01T00:00:00.000Z"
}
```

PATCH принимает только `{"summaryLength":"short"}` или
`{"summaryLength":"standard"}`. Пустое тело, другие значения и дополнительные поля
отклоняются с `400`. `short` означает одно предложение, `standard` — 2–3 предложения.
Смена предпочтения не запускает генерацию саммари.

`UsersService` принимает только идентичность из доверенного серверного кода.
Один upsert по `(auth_issuer, auth_subject)` защищает от дубликатов при параллельном
первом обращении. Отсутствующий email сохраняет прежнее значение. `updated_at`
меняется только при изменении email или настройки; повторное сохранение того же
значения сохраняет временную метку. UUID и начальные даты назначает PostgreSQL.
Миграции и автоматическая синхронизация схемы для модуля не добавлялись.

### Проверки пользователей

`pnpm test` собирает приложение и запускает встроенный Node.js test runner.
HTTP-тесты проходят через Nest/Express без открытия сетевого порта. Тесты mock-режима
используют настоящий `AuthModule` и подменённый репозиторий. Проверяется также
запрет mock-режима в production и его отключение по умолчанию.

Для проверки реального upsert и конкурентных запросов задайте `TEST_DATABASE_URL`
на отдельную тестовую PostgreSQL-базу и запустите `pnpm test`. Пользователь базы
должен иметь право создавать схемы. Тест создаёт отдельную схему с таблицей `users`
из начальной миграции и удаляет её после проверки. Он не применяет миграции
к рабочим таблицам. Проверка включает POST/PATCH/GET с локальными токенами
Alice и Bob, отказ без токена и с неизвестным токеном, а также конкурентный upsert.
Без `TEST_DATABASE_URL` интеграционный тест пропускается;
отказ sandbox в сетевом доступе (`EPERM`) также явно отмечается как пропуск.

## Bruno

Коллекция API находится в [`bruno/`](bruno/README.md).
В приложении Bruno выберите **Open Collection**, откройте папку `bruno` и выберите
окружение `local`. В текущей локальной конфигурации `baseUrl` — `http://localhost:1337`.

Для полного прогона сначала запустите PostgreSQL, примените миграции и запустите API:

```sh
pnpm db:up
pnpm db:migrate
NODE_ENV=development AUTH_MODE=mock TOPIC_GENERATOR_MODE=mock pnpm start:dev
```

В другом терминале:

```sh
pnpm test:api
```

Команда использует Bruno CLI 3.0.0 через `pnpm dlx`; при первом запуске нужен доступ
к npm-реестру. Коллекция содержит базовые POST/GET/PATCH запросы текущего
пользователя и создание темы, без тестовых сценариев и скриптов. Bearer-токен задаётся переменной
`token`: `local-alice` или `local-bob`. Подробности — в [инструкции коллекции](bruno/README.md).

## Создание темы

`POST /users/me/topics` принимает только `{ "text": "Crime news in Utah" }`.
Текст обрезается по краям; пустая строка, другие типы и лишние поля возвращают `400`.
Без аутентификации — `401`. Профиль должен уже существовать: сначала выполните
`POST /users/me`; при отсутствии профиля создание темы возвращает `404`.
Поведение `GET /users/me` сохранено: он по-прежнему находит или создаёт профиль.

Ответ: `{ "id": "UUID", "text": "Crime news in Utah", "createdAt": "ISO date" }`.
Новая тема возвращается с `201`, существующая подписка этого пользователя
на точно такой же текст после trim — с `200`. Регистр и внутренние пробелы
текста темы при сравнении сохраняются.

Доступны генераторы `routerai` и `mock`. Для mock задайте `TOPIC_GENERATOR_MODE=mock`
при `NODE_ENV=development` или `test`. Иначе mock запрещён при запуске.
Значение по умолчанию — `disabled`: новая тема получает `503`.
Существующая тема может быть возвращена без вызова генератора.

Mock поддерживает только `Crime news in Utah` (без учёта регистра после trim),
чтобы фиксированные запросы не подменяли смысл произвольной темы. Другой текст
возвращает `422`. Результат — 5 англоязычных запросов (2 `core`, 3 `supplemental`)
и критерии `description`, `required: string[]`, `exclude: string[]`.
RouterAI поддерживает произвольные темы. Общий контракт генераторов — `TopicQueryGenerator`.

Валидация результата проверяет структуру, ровно 5 запросов, ровно два `core`,
латинское написание запросов и отсутствие дублей после NFKC, trim, свёртки пробелов
и приведения к нижнему регистру. Ошибка генерации или невалидный результат — `502`,
до записи темы. Семантическое соответствие и английский язык задаются контрактом
генератора и системным промптом; структурная валидация не заменяет оценку смысла.

Источник берётся из `SEARCH_SOURCE` (по умолчанию `google_news_rss`), параметры —
из `SEARCH_SOURCE_PARAMS` (JSON-объект, по умолчанию `{}`). При создании одной
транзакцией сохраняются тема, подписка, поисковые запросы и связи с приоритетами.
В транзакции блокируется строка пользователя и повторно проверяется подписка.
Между пользователями темы создаются отдельно, поисковые запросы переиспользуются
по существующему уникальному ключу; расписание и история опроса сохраняются.
RSS, эмбеддинги и генерация саммари не запускаются. Схема БД не меняется.

Тесты тем входят в `pnpm test`. PostgreSQL-тесты требуют `TEST_DATABASE_URL`
на тестовую базу с установленным pgvector и правом создания схем.
Они проверяют HTTP, 20 параллельных запросов, переиспользование запросов двумя
пользователями, сохранение расписания и откат при искусственном сбое сохранения.
Таблицы создаются в отдельной временной схеме и удаляются после проверки;
рабочие таблицы не изменяются.

## Общий LLM-клиент

Переиспользуемый OpenAI-compatible клиент находится в [`src/llm/`](src/llm/).
`OpenAiCompatibleLlmClient` принимает endpoint, серверный API-ключ, модель по
умолчанию и таймаут. Он поддерживает системные, developer, пользовательские и
assistant-сообщения, `temperature`, `maxTokens`, переопределение модели, обычный
текст и JSON mode:

```ts
const llm = new OpenAiCompatibleLlmClient({
  endpoint: 'https://provider.example/v1/chat/completions',
  apiKey: process.env.PROVIDER_API_KEY!,
  defaultModel: 'provider/model',
  timeoutMs: 60_000,
});

const result = await llm.completeJson({
  messages: [
    { role: 'system', content: 'Return a JSON object.' },
    { role: 'user', content: JSON.stringify({ text }) },
  ],
  temperature: 0.2,
  maxTokens: 4096,
});
```

Клиент нормализует `content`, `finishReason`, `model` и `usage`. Ошибки имеют
стабильный тип `LlmClientError` и коды `http`, `network`, `timeout`, `aborted`,
`invalid_response`, `invalid_json`, `incomplete`, `refusal` и `empty_response`.
Тело ответа и ключ не включаются в ошибки. Автоматических повторов нет; решение
о retry принимает вызывающий воркер с учётом идемпотентности задачи.
Опциональный `reasoningEffort` преобразуется в `reasoning_effort`; если опция не
задана, поле в запрос не попадает.

`OpenAiCompatibleEmbeddingClient` обслуживает OpenAI-compatible `/embeddings`:
передаёт строковый input, модель, `encoding_format: "float"` и требуемую
размерность, затем проверяет, что ответ содержит ровно столько конечных чисел.

## RouterAI

Для реальной генерации поисковых запросов задайте в `.env`:

```dotenv
TOPIC_GENERATOR_MODE=routerai
ROUTERAI_API_KEY=your_routerai_api_key
ROUTERAI_MODEL=deepseek/deepseek-v4.1-flash-1017
ROUTERAI_TIMEOUT_MS=60000
```

Ключ хранится только на сервере. Не добавляйте его в Bruno, HTTP-тело или репозиторий.
Переменные RouterAI перечислены в `.env.example`. Добавьте отсутствующие настройки
в локальный `.env` и заполните ключ; существующий `.env` целиком не перезаписывайте.
Для режима `routerai` отсутствие ключа останавливает запуск приложения с ошибкой.
Модель по умолчанию соответствует примеру выше. Таймаут — 60 секунд,
настраивается от 1 до 300000 миллисекунд.

Для локальной работы с тестовыми токенами:

```sh
NODE_ENV=development AUTH_MODE=mock TOPIC_GENERATOR_MODE=routerai pnpm start:dev
```

Создайте профиль через `POST /users/me`, затем отправьте `POST /users/me/topics`
из Bruno. API и формат запроса не меняются; переключается только серверный генератор.
Если эта тема уже создана, API вернёт её без обращения к провайдеру.

Генератор тем использует общий `OpenAiCompatibleLlmClient`, стандартный Node.js
`fetch` и
[Chat Completions RouterAI](https://routerai.ru/docs/guides/overview/quickstart),
передавая модель, Bearer-ключ, системный промпт и текст темы отдельным сообщением.
JSON-режим запрашивается через `response_format: { type: "json_object" }`.
Промпт находится в [`src/topics/topic-query.prompt.ts`](src/topics/topic-query.prompt.ts):
ровно 5 уникальных английских запросов, 2 `core` и точные критерии интереса.
Текст пользователя передаётся как данные и не должен менять правила генерации.

Сетевые ошибки, HTTP-ошибки RouterAI, некорректный JSON, отказ модели или
незавершённая генерация возвращают `502`, истечение таймаута — `504`.
В клиентские ошибки не попадают ключ и тело ответа провайдера.
Автоматических повторов и перехода на mock при сбое нет.
Результат проходит прежнюю проверку количества, уникальности и критериев
до открытия транзакции; при невалидном результате частичные записи не создаются.

`pnpm test` проверяет HTTP-контракт RouterAI с подменённым `fetch`, ошибки,
таймаут и отсутствие записи при невалидной генерации. Тесты не расходуют средства
у провайдера и не требуют реального ключа.

## Ресолвер ссылок и извлечение статей

Логика из проекта `google-rss-url-resolver` перенесена в
[`src/article-resolver/`](src/article-resolver/article-resolver.module.ts).
Отдельный `ArticleResolverModule` экспортирует `ArticleResolverService`.
Он не подключён к HTTP-приложению. RSS-воркер использует общий парсер RSS и
`GoogleNewsLinksService`; полное получение текста через `ArticleResolverService`
остаётся следующему этапу обработки.
При импорте и создании сервиса сеть и Chromium не запускаются.
Модуль не обращается к БД, не меняет расписание опроса и не создаёт фоновых задач.

Методы сервиса:

- `fetchFeed(query, locale)` — запрос Google News RSS по поисковой строке и разбор элементов.
- `resolveLinks(items, locale)` — раскрытие Google News URL в URL издателя.
- `fetchArticle(url, options)` — HTTP-загрузка и извлечение текста с опциональным Puppeteer fallback.
- `resolveAndFetch(items, locale, options)` — раскрытие ссылок и получение статей пакетом.
- `searchAndFetch(query, locale, options)` — все этапы последовательно.
- `closeBrowser()` — освободить лениво созданный браузер после завершения пакета.

Пример вызова из будущего сервиса воркера, получившего `ArticleResolverService`
через внедрение зависимостей:

```ts
const locale = { hl: 'en-US', gl: 'US', ceid: 'US:en' };
const items = await resolver.fetchFeed('Utah crime news', locale);
const results = await resolver.resolveAndFetch(items.slice(0, 10), locale, {
  browser: true,
  minWords: 200,
});
```

`locale` соответствует параметрам источника `search_queries.source_params`;
выбор поисковых запросов и запись результатов в БД относятся к RSS-воркеру.
У каждой записи сохраняются заголовок, источник, дата публикации и Google URL.
При раскрытии добавляются `url` издателя и метод разрешения, либо `error`
с кодом, HTTP-статусом и `retryAfter`, если их вернул ресолвер.
Порядок записей сохраняется, ошибка одной ссылки не удаляет успешные результаты.
Пустая RSS-лента — допустимый результат; HTTP-ошибка или повреждённая лента
выбрасывают ошибку вместо возврата пустого списка.

`inspection` содержит извлечённый `text`, число слов, `finalUrl`, классификацию,
признак `articleTextPresent`, метод `http`/`puppeteer` и результаты обеих попыток.
`articleTextPresent: null` означает сбой получения, а не доказанное отсутствие текста.
Классификации различают блокировку, предполагаемый paywall, согласие на cookies,
динамическую страницу, видео, недостаточный текст и HTTP-ошибку.
Если браузер не запустился, сохраняется диагностика HTTP и ошибка браузерной попытки.

Сохранены Readability и извлечение `articleBody` из JSON-LD, включая вложенные
`@graph`. Выбирается более длинный по числу слов текст. HTTP-парсер не выполняет
JavaScript и не загружает подресурсы. Объём HTTP-тела и отрендеренного HTML ограничен
10 MB. Порог в 200 слов — эвристика: он не гарантирует полноту статьи.

После установки зависимостей подготовьте Chromium для fallback:

```sh
pnpm install
pnpm browser:install
```

Настройки перечислены в `.env.example`: `ARTICLE_BROWSER_ENABLED`,
`ARTICLE_MIN_WORDS`, `ARTICLE_HTTP_TIMEOUT_MS`, `ARTICLE_BROWSER_TIMEOUT_MS`,
`ARTICLE_RENDER_TIMEOUT_MS`, `GOOGLE_NEWS_TIMEOUT_MS`, `GOOGLE_NEWS_DELAY_MS`
и `RSS_TIMEOUT_MS`. Browser fallback по умолчанию включён, запускается только
если HTTP не нашёл достаточно текста. Для HTTP-only задайте
`ARTICLE_BROWSER_ENABLED=false` или передайте `{ browser: false }` при вызове.
Без установленного Chromium HTTP-обработка работает, а неуспешный fallback
возвращает `browser_failed` внутри `inspection.attempts.puppeteer`.

Google News URL раскрываются с concurrency 1 и задержкой 1000 ms, как в исходном
ресолвере. Пакетное извлечение статей также идёт последовательно с этой задержкой.
Puppeteer переиспользует один процесс и создаёт отдельный browser context на статью.
Context закрывается после каждой попытки. Браузер закрывается через
`closeBrowser()` или NestJS shutdown hook после завершения работы воркера.

Зависимости закреплены на версиях исходного проекта, внешняя папка ресолвера
для работы приложения не нужна. TypeScript использует `Node16` module resolution,
чтобы сохранять нативные динамические ESM-импорты Google News resolver и Puppeteer;
выходной код приложения остаётся CommonJS.
`pnpm test` включает перенесённые проверки парсинга и fallback, RSS, протокол
Google News RPC, лимиты тела и обработку частичных ошибок. Сеть и запуск реального
Chromium в этих тестах подменяются.

## RSS-воркер

Отдельный процесс из той же сборки, без HTTP-сервера:

```sh
pnpm db:up
pnpm build
pnpm worker:rss
```

Для разработки с пересборкой — `pnpm worker:rss:dev`. API запускается отдельно.
Используется тот же `.env` и `DATABASE_URL`. Настройки аутентификации API воркеру
не нужны. `ROUTERAI_API_KEY` обязателен, поскольку независимый article-цикл после
извлечения текста получает summary события через LLM.
Миграции и синхронизация схемы автоматически не выполняются.

Для MVP запускайте **один экземпляр**. RSS-цикл выбирает до 5 готовых запросов,
обрабатывает их последовательно, затем ждёт 5 секунд. Следующий RSS-цикл начинается
только после завершения предыдущего. В том же процессе независимо работает цикл
обработки статей, поэтому скачивание страниц не задерживает опрос RSS.
`SIGINT`/`SIGTERM` отменяют новые циклы, дожидаются выполняющейся работы и закрывают
браузер и пул PostgreSQL.

В выборку попадают `search_queries` с `next_poll_at <= now()`, связанные с темой,
у которой есть хотя бы одна подписка `user_topics`. Общий запрос нескольких тем
выбирается один раз. Если хотя бы у одной активной темы приоритет `core`, интервал
после успеха — 30 минут; иначе — 3 часа. Неподписанные темы на приоритет не влияют.

Адаптер источника строит URL из `query_text` и `source_params.hl/gl/ceid`.
Сейчас обслуживается источник из `SEARCH_SOURCE` (по умолчанию `google_news_rss`)
через адаптер Google News. Другие значения `source` не опрашиваются этим процессом.
`GOOGLE_NEWS_RSS_URL` задаёт endpoint ленты; обычное значение —
`https://news.google.com/rss/search`, локальный HTTP endpoint используется в тестах.

RSS, Google News RPC и каждый redirect внутри источника проходят через один
ограничитель: по умолчанию не чаще одного запроса в секунду. Redirect к издателю
используется только для определения URL — HTML издателя не скачивается.
Сам RSS-цикл не запускает браузер, Readability, LLM, эмбеддинги или сборку событий.
Извлечение текста выполняет независимый цикл обработки статей, описанный ниже.

До раскрытия ссылок адаптер проверяет `pubDate`. Публикации без валидной даты и
публикации старше `RSS_ARTICLE_MAX_AGE_HOURS` (по умолчанию последние 24 часа)
пропускаются, поэтому на них не расходуются запросы к Google News resolver. В
логах `rss_feed_received`, `rss_links_resolved`, `rss_poll_saving` и `rss_poll`
выводится `filteredByDate`; первый лог дополнительно разделяет
`missingPubDate` и `stalePubDate` и показывает рассчитанный `cutoff`.

URL оригинала нормализуется: стандартная нормализация URL/hostname/default port,
удаление fragment и известных tracking-параметров (`utm_*`, `fbclid`, `gclid` и др.),
сортировка query-параметров. Значимые параметры, например `id`, сохраняются.
Google/consent URL, отсутствующие и нераскрытые ссылки пропускаются и учитываются
в `unresolved`. Ошибки транспорта при раскрытии ссылок откладывают весь опрос;
отсутствие подписи или результата RPC считается нераскрытой публикацией.

Сеть выполняется до транзакции. Одной транзакцией сохраняются:

- новые `articles` с `processing_status=pending`;
- `query_articles` для найденных статей, включая уже известные URL;
- `last_polled_at`, `last_success_at`, HTTP-статус, сброс счётчика ошибок и следующее время опроса.

Известная статья сохраняет UUID, статус и остальные поля. Повторный опрос не
дублирует статью или существующую связь. Появление статьи в другом запросе добавляет
ещё одну связь. При ошибке сохранения транзакция откатывается целиком.

Неуспешный опрос увеличивает `consecutive_failures`, сохраняет `last_polled_at`
и последний известный HTTP-статус (либо `null`, если ответа не было). `last_success_at`
не меняется. Backoff начинается с 1 минуты, удваивается до 1 часа.
При `429` источник останавливается целиком до максимума из backoff и `Retry-After`
(секунды или HTTP-date). `next_poll_at` всех его запросов сдвигается вперёд без
сокращения уже более позднего расписания; неотправленные запросы не получают
ложных ошибок. Сохранённая строка с `last_http_status=429` и будущим `next_poll_at`
также блокирует выборку источника после перезапуска, включая новые запросы.

Итог каждого опроса логируется структурой `rss_poll`: ID запроса, источник,
результат, `returned`, `created`, `linked`, `unresolved`, а при ошибке — статус,
счётчик ошибок и следующее время попытки. Пустая валидная лента считается успехом.
До завершения опроса также выводятся `rss_batch_started`, `rss_poll_started`,
`rss_feed_received`, прогресс `rss_links_resolving` (каждые 10 публикаций),
`rss_links_resolved` и `rss_poll_saving`. При отсутствии работы выводится
`rss_idle` с причиной и временем следующей проверки, не чаще раза в минуту.

Основные настройки в `.env.example` (интервалы в миллисекундах):

| Переменная                     | По умолчанию |
| ------------------------------ | -----------: |
| `RSS_CORE_INTERVAL_MS`         |    `1800000` |
| `RSS_SUPPLEMENTAL_INTERVAL_MS` |   `10800000` |
| `RSS_WORKER_BATCH_SIZE`        |          `5` |
| `RSS_WORKER_CYCLE_MS`          |       `5000` |
| `RSS_SOURCE_MIN_INTERVAL_MS`   |       `1000` |
| `RSS_ARTICLE_MAX_AGE_HOURS`    |         `24` |
| `RSS_RETRY_BASE_MS`            |      `60000` |
| `RSS_RETRY_MAX_MS`             |    `3600000` |
| `RSS_TIMEOUT_MS`               |      `15000` |
| `GOOGLE_NEWS_TIMEOUT_MS`       |      `15000` |

### Обработка статей

Новые строки `articles` со статусом `pending` атомарно забираются отдельным циклом:
транзакционно безопасный запрос с `FOR UPDATE SKIP LOCKED` переводит их в
`processing`, после чего страницы скачиваются вне транзакции. Одновременно
обрабатываются две статьи. Успешно извлечённый текст записывается в
`extracted_text`, статус меняется на `processed`; недоступный текст получает
`failed`, а заведомо неподходящий контент — `skipped`.

Article-worker использует только обычный HTTP и не запускает browser fallback,
даже если `ARTICLE_BROWSER_ENABLED=true` для других вызовов резолвера. Каждый
redirect обрабатывается вручную; до запроса исходный адрес и каждый следующий
адрес проверяются через DNS, и loopback, private, link-local и специальные IP
диапазоны отклоняются. Общий таймаут задаётся `ARTICLE_HTTP_TIMEOUT_MS`, тело
ограничено 10 МБ, количество redirect — пять. Основной текст извлекается через
Readability без выполнения скриптов и загрузки ресурсов страницы.

`updated_at`, установленный при получении задачи, служит lease/fencing token.
Задача в `processing` возвращается в выборку после пяти минут. Завершение обновляет
строку только при совпадении исходного токена, поэтому результат старой зависшей
попытки не может перезаписать результат новой. Миграция для этого не требуется.

| Переменная                    |              По умолчанию |
| ----------------------------- | ------------------------: |
| `ARTICLE_WORKER_CONCURRENCY`  |                       `2` |
| `ARTICLE_WORKER_CYCLE_MS`     |                    `5000` |
| `ARTICLE_PROCESSING_LEASE_MS` |                  `300000` |
| `ARTICLE_LLM_MAX_CHARS`       |                  `100000` |
| `ROUTERAI_EMBEDDING_MODEL`    | `qwen/qwen3-embedding-8b` |

После извлечения текста article-worker вызывает RouterAI через общий LLM-клиент.
В запрос передаются заголовок, время публикации (`null`, если неизвестно) и первые
`ARTICLE_LLM_MAX_CHARS` символов текста. Для этого запроса всегда задаётся
`reasoning_effort: "none"`. JSON mode не используется: модель возвращает только
plain-text summary на английском в один короткий абзац из 1–3 предложений.
Одна статья всегда представляет одно событие и одно summary.

После успешного LLM-ответа summary сохраняется в `articles.llm_summary`, статья
получает `processed`, а `extracted_text` сохраняется той же fenced-операцией.
`structured_content` на этом этапе не заполняется. При ошибке модели статья получает `failed`,
извлечённый текст сохраняется, а безопасная причина записывается в `last_error`.
Уже `processed` статьи повторно не выбираются. Автоматический retry для `failed`,
и сборка событий пока не запускаются. Для отладки каждый успешный ответ выводится
на уровне `debug` как `article_event_summary`: ID, заголовок статьи и полный текст
summary.

После summary воркер вызывает RouterAI `/api/v1/embeddings` с моделью
`qwen/qwen3-embedding-8b`, передаёт `dimensions: 1024` и требует в ответе ровно
1024 конечных числа. Вектор пока существует только в памяти и полностью логируется
как `article_summary_embedding` вместе с моделью и размерностью. В БД embedding не
записывается. Если embedding-запрос не удался или провайдер вернул другую
размерность, статья получает `failed`; уже полученные `extracted_text` и
`llm_summary` сохраняются. Endpoint и OpenAI-compatible формат описаны в
[материалах RouterAI](https://routerai.ru/pages/anythingllm-routerai).

По полученному вектору воркер сразу ищет до пяти ближайших строк
`events.embedding` по cosine distance (`<=>`). В выборку попадают только
непустые 1024-мерные векторы; считается, что все они построены той же моделью.
Результаты не меняют события и существуют только в памяти. Debug-событие
`article_event_matches` содержит `articleId`, количество совпадений и для каждого
события — ID, title, текущую version, `occurredAt`, обе версии summary и cosine
similarity (`1 - distance`). Порог similarity пока не применяется: возвращаются
top-5 либо меньше, если совместимых событий недостаточно.

Если кандидатов нет, статья сразу классифицируется как новое событие и второй
LLM-вызов не выполняется. Иначе RouterAI сравнивает `articles.llm_summary` с
`summary_standard` найденных событий и возвращает точный ID одного кандидата
либо `null`. Ответ вне переданного набора ID считается ошибкой модели. `null`
означает новое событие.

Для нового события воркер создаёт строку `events`: заголовок берётся из статьи,
`facts` начинается с пустого объекта, 1024-мерный embedding переносится из памяти,
`summary_standard` получает полное LLM-summary, а `summary_short` — его первое
предложение. `summary_version` устанавливается в `1`; `occurred_at` остаётся
`NULL`, потому что время публикации нельзя считать временем события. Для нового
или найденного события связь в `event_articles` добавляется идемпотентно в той же
fenced SQL-операции, которая переводит статью в `processed`. Поэтому устаревшая
попытка не может создать событие или связь. Результат классификации и фактический
ID события логируются как `article_event_classified`.

В одном процессе участок повторного поиска кандидатов, LLM-классификации и записи
события выполняется последовательно. Поэтому следующая параллельно подготовленная
статья увидит только что созданное событие перед принятием решения. Эта защита
рассчитана на текущий MVP с одним экземпляром воркера; несколько процессов
потребуют распределённой координации.

Проверки:

```sh
pnpm test:rss-worker
```

Для реальной проверки с PostgreSQL и локальным HTTP-сервером задайте
`TEST_DATABASE_URL` на тестовую базу с pgvector и правом создавать схемы:

```sh
TEST_DATABASE_URL='postgresql://postgres:postgres@localhost:5433/ai_news_digest' pnpm test:rss-worker
```

Тест создаёт отдельную временную схему из существующей миграции и удаляет её после
проверок; рабочие таблицы не изменяются. Проверяются общий запрос двух тем,
две связи одной статьи, идемпотентный повторный опрос, source-wide пауза после `429`,
backoff и откат при сбое записи. Без `TEST_DATABASE_URL` или при отказе sandbox
в сетевом доступе тест явно пропускается. Модульные тесты используют подменённый
`fetch` и проверяют также общую частоту запросов, раскрытие Google URL,
отсутствие скачивания текста и корректное завершение процесса.
