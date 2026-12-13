import { UiIcon } from './ui-icon';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ApiFetch, Topic } from './api';
import { useSession } from './session';
import { CreateTopicModal } from './create-topic-modal';
import { DeleteTopicModal } from './delete-topic-modal';
import { WorkerStatusModal } from './worker-status-modal';
import { EventHeading } from './event-heading';
const showTopicSearch = false;

type Sort = 'updated' | 'publishedAt' | 'articleCount';
const sortLabels = {
  updated: 'По обновлению',
  publishedAt: 'По дате публикации',
  articleCount: 'По числу статей',
} satisfies Record<Sort, string>;

type TopicSort = 'created' | 'events' | 'unread';

function readFeedUnread(key: string) {
  const known = new Set<string>();
  const pending = new Map<string | undefined, Set<string>>();
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? 'null');
    for (const id of Array.isArray(saved?.known) ? saved.known : []) {
      if (typeof id === 'string') known.add(id);
    }
    for (const entry of Array.isArray(saved?.pending) ? saved.pending : []) {
      if (!Array.isArray(entry)) continue;
      const [name, ids] = entry;
      if ((name === null || typeof name === 'string') && Array.isArray(ids)) {
        pending.set(
          name ?? undefined,
          new Set(ids.filter((id) => typeof id === 'string')),
        );
      }
    }
    return { known, pending, baseline: saved?.baseline === true };
  } catch {
    return { known, pending, baseline: false };
  }
}

function topicsWithPendingEvents(
  pending: Map<string | undefined, Set<string>>,
) {
  return new Set(
    [...pending].flatMap(([name, ids]) =>
      name !== undefined && ids.size > 0 ? [name] : [],
    ),
  );
}

function readFeedPreferences(key: string) {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? 'null');
    const sort: Sort =
      saved?.sort === 'publishedAt' || saved?.sort === 'articleCount'
        ? saved.sort
        : 'updated';
    const topicSort: TopicSort =
      saved?.topicSort === 'events' || saved?.topicSort === 'unread'
        ? saved.topicSort
        : 'created';
    const topicId =
      typeof saved?.topicId === 'string' ? saved.topicId : undefined;
    const topicSearch =
      typeof saved?.topicSearch === 'string' ? saved.topicSearch : '';
    return {
      sort,
      topicSort,
      topicId,
      topicSearch,
      hotOnly: saved?.hotOnly === true,
    };
  } catch {
    return undefined;
  }
}

type Article = {
  id: string;
  title: string;
  canonicalUrl: string;
  publisher: string | null;
  publishedAt: string | null;
};

type FeedEvent = {
  id: string;
  title: string;
  summaryShort: string | null;
  summaryStandard: string | null;
  lastMaterialUpdateAt: string;
  topics: string[];
  articles: Article[];
};

type FeedPage = { events: FeedEvent[]; nextCursor: string | null };
type FeedSidebar = {
  total: number;
  counts: Record<string, number>;
  events: Pick<FeedEvent, 'id' | 'topics'>[];
};

const dateFormat = new Intl.DateTimeFormat('ru', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
});
const plurals = new Intl.PluralRules('ru');

function articleCountLabel(count: number) {
  const form = plurals.select(count);
  return `${count} ${form === 'one' ? 'статья' : form === 'few' ? 'статьи' : 'статей'}`;
}

function isHotEvent(event: FeedEvent) {
  return event.articles.length >= 5;
}

function EventCard({ event, isNew }: { event: FeedEvent; isNew: boolean }) {
  const [detailsOpen, setDetailsOpen] = useState(false);
  const detailsId = `event-details-${event.id}`;
  const publication = event.articles.reduce<number | undefined>(
    (latest, article) => {
      if (!article.publishedAt) return latest;
      const value = Date.parse(article.publishedAt);
      return latest === undefined ? value : Math.max(latest, value);
    },
    undefined,
  );
  const eventDate = publication ?? Date.parse(event.lastMaterialUpdateAt);

  return (
    <article className={isNew ? 'event-card event-card-new' : 'event-card'}>
      <div className="event-meta">
        <div className="event-topics">
          {isHotEvent(event) && (
            <span
              role="img"
              aria-label="Горячее событие"
              title="Пять статей или больше"
            >
              🔥
            </span>
          )}
          {isNew && <span className="event-tag new-event-tag">Новое</span>}
          {event.topics.map((topic) => (
            <span className="event-tag" key={topic}>
              {topic}
            </span>
          ))}
        </div>
        <time dateTime={new Date(eventDate).toISOString()}>
          {dateFormat.format(eventDate)}
        </time>
      </div>
      <EventHeading title={event.summaryShort?.trim() || event.title} />
      {event.summaryStandard?.trim() && (
        <>
          <button
            type="button"
            className="event-details-toggle"
            aria-expanded={detailsOpen}
            aria-controls={detailsId}
            onClick={() => setDetailsOpen((open) => !open)}
          >
            {detailsOpen ? 'Скрыть детали' : 'Показать детали'}
          </button>
          <div id={detailsId} hidden={!detailsOpen}>
            <p className="event-summary">{event.summaryStandard}</p>
          </div>
        </>
      )}
      {event.articles.length > 0 && (
        <details className="event-sources">
          <summary className="sources-label">
            {articleCountLabel(event.articles.length)}
          </summary>
          <ul className="source-list">
            {event.articles.map((article) => (
              <li key={article.id}>
                <a
                  href={article.canonicalUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {article.title}
                </a>
                <span className="muted">
                  {[
                    article.publisher,
                    article.publishedAt &&
                      dateFormat.format(new Date(article.publishedAt)),
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </article>
  );
}

async function loadJson<T>(
  apiFetch: ApiFetch,
  path: `/${string}`,
  signal: AbortSignal,
): Promise<T> {
  const response = await apiFetch(path, { signal });
  if (!response.ok) {
    throw new Error(
      response.status === 401
        ? 'API отклонил авторизацию.'
        : `API вернул ошибку HTTP ${response.status}.`,
    );
  }
  return response.json();
}

export function Feed() {
  const { apiFetch, name, logout, preferenceScope } = useSession();
  const preferencesKey = `ai-news-digest:feed:${preferenceScope}`;
  const unreadKey = `${preferencesKey}:unread`;
  const [initialPreferences] = useState(() =>
    preferenceScope ? readFeedPreferences(preferencesKey) : undefined,
  );
  const [sort, setSort] = useState<Sort>(initialPreferences?.sort ?? 'updated');
  const [hotOnly, setHotOnly] = useState(initialPreferences?.hotOnly ?? false);
  const [topicId, setTopicId] = useState<string | undefined>(
    initialPreferences?.topicId,
  );
  const [restoringTopic, setRestoringTopic] = useState(
    initialPreferences?.topicId !== undefined,
  );
  const [newTopicOpen, setNewTopicOpen] = useState(false);
  const [topicsOpen, setTopicsOpen] = useState(false);
  const feedTitle = useRef<HTMLHeadingElement>(null);
  const [workerStatusOpen, setWorkerStatusOpen] = useState(false);
  const [topicToDelete, setTopicToDelete] = useState<Topic>();
  const [topics, setTopics] = useState<Topic[]>([]);
  const [topicSearch, setTopicSearch] = useState(
    initialPreferences?.topicSearch ?? '',
  );
  const [topicSort, setTopicSort] = useState<TopicSort>(
    initialPreferences?.topicSort ?? 'created',
  );
  const [topicsError, setTopicsError] = useState(false);
  const [revision, setRevision] = useState(0);
  const [feedPage, setFeedPage] = useState<{ key: string; page: FeedPage }>();
  const cachedPages = useRef(new Map<string, FeedPage>());
  const nextPageRequest = useRef<() => void>(() => undefined);
  const nextPageMarker = useRef<HTMLDivElement>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState(false);
  const [initialUnread] = useState(() => readFeedUnread(unreadKey));
  const knownEventIds = useRef(initialUnread.known);
  const pendingNewEvents = useRef(initialUnread.pending);
  const [sidebar, setSidebar] = useState<FeedSidebar>();
  const hasFeedBaseline = useRef(initialUnread.baseline);
  const [unreadTopics, setUnreadTopics] = useState(() =>
    topicsWithPendingEvents(initialUnread.pending),
  );
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();

  const syncUnread = useCallback(() => {
    setUnreadTopics(topicsWithPendingEvents(pendingNewEvents.current));
    if (!preferenceScope) return;
    try {
      localStorage.setItem(
        unreadKey,
        JSON.stringify({
          baseline: hasFeedBaseline.current,
          known: [...knownEventIds.current],
          pending: [...pendingNewEvents.current].map(([name, ids]) => [
            name,
            [...ids],
          ]),
        }),
      );
    } catch {
      // The feed remains usable when browser storage is disabled.
    }
  }, [preferenceScope, unreadKey]);

  useEffect(() => {
    if (!preferenceScope || restoringTopic) return;
    try {
      localStorage.setItem(
        preferencesKey,
        JSON.stringify({ sort, hotOnly, topicId, topicSort, topicSearch }),
      );
    } catch {
      // The feed remains usable when browser storage is disabled.
    }
  }, [
    preferenceScope,
    preferencesKey,
    restoringTopic,
    sort,
    hotOnly,
    topicId,
    topicSort,
    topicSearch,
  ]);

  useEffect(() => {
    const controller = new AbortController();
    setTopicsError(false);
    void loadJson<Topic[]>(apiFetch, '/users/me/topics', controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        setTopics(result);
        if (restoringTopic) {
          setTopicId((current) =>
            result.some(({ id }) => id === current) ? current : undefined,
          );
          setRestoringTopic(false);
        }
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setTopicsError(true);
        if (restoringTopic) {
          setTopicId(undefined);
          setRestoringTopic(false);
        }
      });
    return () => controller.abort();
  }, [apiFetch, revision, restoringTopic]);

  const selectedTopic = topics.find(({ id }) => id === topicId);
  const selectedTopicName = selectedTopic?.text;

  useEffect(() => {
    const controller = new AbortController();
    let inFlight = false;
    async function refreshIndex() {
      if (inFlight || document.visibilityState !== 'visible') return;
      inFlight = true;
      try {
        const index = await loadJson<FeedSidebar>(
          apiFetch,
          '/users/me/feed/sidebar',
          controller.signal,
        );
        if (controller.signal.aborted) return;
        for (const event of index.events) {
          if (knownEventIds.current.has(event.id)) continue;
          knownEventIds.current.add(event.id);
          if (!hasFeedBaseline.current) continue;
          for (const name of [undefined, ...event.topics]) {
            const pending =
              pendingNewEvents.current.get(name) ?? new Set<string>();
            pending.add(event.id);
            pendingNewEvents.current.set(name, pending);
          }
        }
        hasFeedBaseline.current = true;
        setSidebar(index);
        syncUnread();
      } catch {
        // Keep the last successful index until the next refresh.
      } finally {
        inFlight = false;
      }
    }
    void refreshIndex();
    const timer = window.setInterval(refreshIndex, 30_000);
    document.addEventListener('visibilitychange', refreshIndex);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refreshIndex);
    };
  }, [apiFetch, revision, syncUnread]);

  const feedKey = JSON.stringify([topicId, sort, hotOnly]);
  useEffect(() => {
    if (restoringTopic) return;
    const controller = new AbortController();
    const params = new URLSearchParams({ limit: '30' });
    if (sort !== 'updated') params.set('sort', sort);
    if (topicId) params.set('topicId', topicId);
    if (hotOnly) params.set('hotOnly', 'true');
    let current = cachedPages.current.get(feedKey);
    let inFlight = false;
    let firstLoad = true;
    setError(undefined);
    setMoreError(false);
    setLoadingMore(false);
    setLoading(!current);

    async function loadPage(append = false) {
      if (inFlight || (append && !current?.nextCursor)) return;
      inFlight = true;
      if (append) {
        setLoadingMore(true);
        setMoreError(false);
        params.set('cursor', current!.nextCursor!);
      } else {
        params.delete('cursor');
      }
      try {
        const page = await loadJson<FeedPage>(
          apiFetch,
          `/users/me/feed/page?${params}`,
          controller.signal,
        );
        if (controller.signal.aborted) return;
        const previous = current;
        if (append && previous) {
          const known = new Set(previous.events.map(({ id }) => id));
          current = {
            events: [
              ...previous.events,
              ...page.events.filter(({ id }) => !known.has(id)),
            ],
            nextCursor: page.nextCursor,
          };
        } else if (!firstLoad && previous && previous.events.length > 30) {
          const seen = new Set(page.events.map(({ id }) => id));
          current = {
            events: [
              ...page.events,
              ...previous.events.filter(({ id }) => !seen.has(id)),
            ],
            nextCursor: previous.nextCursor,
          };
        } else {
          current = page;
        }
        cachedPages.current.delete(feedKey);
        cachedPages.current.set(feedKey, current);
        if (cachedPages.current.size > 10) {
          const oldestKey = cachedPages.current.keys().next().value;
          if (oldestKey !== undefined) cachedPages.current.delete(oldestKey);
        }
        setFeedPage({ key: feedKey, page: current });
        setError(undefined);
      } catch (cause) {
        if (controller.signal.aborted) return;
        if (append) setMoreError(true);
        else if (!current)
          setError(
            cause instanceof Error ? cause.message : 'Повторите попытку.',
          );
      } finally {
        firstLoad = false;
        inFlight = false;
        if (!controller.signal.aborted) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    }

    nextPageRequest.current = () => void loadPage(true);
    const refreshVisible = () => {
      if (document.visibilityState === 'visible') void loadPage();
    };
    void loadPage();
    const timer = window.setInterval(refreshVisible, 30_000);
    document.addEventListener('visibilitychange', refreshVisible);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refreshVisible);
    };
  }, [apiFetch, feedKey, hotOnly, revision, restoringTopic, sort, topicId]);

  const currentPage =
    feedPage?.key === feedKey
      ? feedPage.page
      : cachedPages.current.get(feedKey);
  const hasNextPage = !!currentPage?.nextCursor;
  useEffect(() => {
    const marker = nextPageMarker.current;
    if (!marker || !hasNextPage || loadingMore || moreError) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) nextPageRequest.current();
      },
      { rootMargin: '400px' },
    );
    observer.observe(marker);
    return () => observer.disconnect();
  }, [feedKey, hasNextPage, loadingMore, moreError, currentPage]);

  const topicCounts = new Map(Object.entries(sidebar?.counts ?? {}));
  const refresh = () => setRevision((value) => value + 1);
  const topicSortRank = (topic: Topic) => {
    switch (topicSort) {
      case 'events':
        return topicCounts.get(topic.text) ?? 0;
      case 'unread':
        return Number(unreadTopics.has(topic.text));
      case 'created':
        return 0;
    }
  };
  const topicSearchQuery = showTopicSearch
    ? topicSearch.trimStart().toLowerCase()
    : '';
  const sortedTopics = topics
    .filter(({ text }) => text.toLowerCase().includes(topicSearchQuery))
    .sort(
      (a, b) =>
        topicSortRank(b) - topicSortRank(a) ||
        Date.parse(a.createdAt) - Date.parse(b.createdAt),
    );
  const visibleEvents = currentPage?.events ?? [];
  const showSkeleton = !currentPage && !error;
  const selectTopic = (nextTopicId: string | undefined) => {
    if (topicsOpen) {
      setTopicsOpen(false);
      feedTitle.current?.focus();
    }
    if (nextTopicId === topicId) return;
    if (!error && currentPage) {
      const pending = pendingNewEvents.current.get(selectedTopicName);
      for (const { id } of visibleEvents) pending?.delete(id);
      syncUnread();
    }
    setError(undefined);
    setTopicId(nextTopicId);
  };

  return (
    <div className="feed-shell">
      <aside className="feed-sidebar">
        <div className="feed-brand">
          <img className="brand-icon" src="/favicon.svg" alt="" />
          <span>AI News Digest</span>
          <button
            type="button"
            className="mobile-topics-toggle select-control"
            aria-expanded={topicsOpen}
            aria-controls="feed-topics"
            onClick={() => setTopicsOpen((open) => !open)}
          >
            <span className="select-label">
              {selectedTopic?.text ?? 'Все события'}
            </span>
            <UiIcon name="chevron" />
          </button>
        </div>
        <nav id="feed-topics" aria-label="Темы ленты" data-open={topicsOpen}>
          <div className="sidebar-heading">
            <div className="sidebar-topic-label">
              <span>Темы ({topics.length})</span>
              <button
                className="icon-button add-topic-button"
                title="Новая тема"
                aria-label="Новая тема"
                onClick={() => setNewTopicOpen(true)}
              >
                <UiIcon name="add" />
              </button>
            </div>
            <div
              className="topic-sort"
              role="group"
              aria-label="Сортировка тем"
            >
              {(
                [
                  ['created', 'calendar', 'По дате создания'],
                  ['events', 'sort', 'По количеству событий'],
                  ['unread', 'bell', 'С новыми событиями сначала'],
                ] as const
              ).map(([key, icon, label]) => (
                <button
                  key={key}
                  className="icon-button"
                  title={label}
                  aria-label={label}
                  aria-pressed={topicSort === key}
                  onClick={() => setTopicSort(key)}
                >
                  <UiIcon name={icon} />
                </button>
              ))}
            </div>
          </div>
          {showTopicSearch && (
            <div className="sidebar-topic-search">
              <input
                type="search"
                placeholder="Поиск по темам"
                aria-label="Поиск по темам"
                value={topicSearch}
                onChange={(event) => setTopicSearch(event.target.value)}
              />
              {topicSearch && (
                <button
                  className="icon-button"
                  aria-label="Очистить поиск"
                  onClick={() => setTopicSearch('')}
                >
                  <UiIcon name="close" />
                </button>
              )}
            </div>
          )}
          <div className="topic-list">
            <button
              className="topic-row"
              aria-current={topicId === undefined ? 'true' : undefined}
              onClick={() => selectTopic(undefined)}
            >
              <span className="topic-menu-item">
                Все события <span>{sidebar?.total ?? 0}</span>
              </span>
            </button>
            {sortedTopics.map(({ id, text }) => (
              <button
                key={id}
                className="topic-row"
                aria-current={topicId === id ? 'true' : undefined}
                onClick={() => selectTopic(id)}
              >
                {unreadTopics.has(text) && (
                  <span
                    className="topic-unread-dot"
                    role="img"
                    aria-label="Есть новые события"
                    title="Есть новые события"
                  />
                )}
                <span className="topic-menu-item">
                  <span className="topic-name" title={text}>
                    {text}
                  </span>
                  <span className="topic-status">
                    {topicCounts.get(text) ?? 0}
                  </span>
                </span>
              </button>
            ))}
          </div>
          {!topicsError && topicSearchQuery && sortedTopics.length === 0 && (
            <div className="sidebar-topic-search-empty">Темы не найдены</div>
          )}
          {topicsError && (
            <div className="ui-error" role="alert">
              Не удалось загрузить темы{' '}
              <button onClick={refresh}>Повторить</button>
            </div>
          )}
        </nav>
      </aside>

      <main className="feed-content">
        <div className="feed-inner">
          <header className="feed-header">
            <h1 ref={feedTitle} className="feed-title" tabIndex={-1}>
              {selectedTopic?.text ?? 'Все события'}
            </h1>
            <div className="feed-user">
              <button
                className="icon-button"
                title="Диагностика воркера"
                aria-label="Диагностика воркера"
                onClick={() => setWorkerStatusOpen(true)}
              >
                <UiIcon name="diagnostics" />
              </button>
              <details className="user-menu">
                <summary className="feed-user-trigger" aria-label={name}>
                  <span className="user-avatar">
                    {name.slice(0, 1).toUpperCase()}
                  </span>
                  <span className="feed-user-name" title={name}>
                    {name}
                  </span>
                </summary>
                {logout && (
                  <button type="button" onClick={() => void logout()}>
                    Выйти
                  </button>
                )}
              </details>
            </div>
          </header>
          {workerStatusOpen && (
            <WorkerStatusModal
              apiFetch={apiFetch}
              onClose={() => setWorkerStatusOpen(false)}
            />
          )}

          <div className="feed-toolbar">
            <span className="muted" aria-live="polite">
              {showSkeleton
                ? 'Загрузка событий…'
                : error
                  ? ''
                  : `Загружено событий: ${visibleEvents.length}`}
            </span>
            <div className="feed-controls">
              <label className="hot-filter">
                <input
                  type="checkbox"
                  checked={hotOnly}
                  onChange={(event) => setHotOnly(event.target.checked)}
                />
                <span>Только горячие</span>
              </label>
              <div className="feed-sort select-control">
                <span className="select-label" aria-hidden="true">
                  {sortLabels[sort]}
                </span>
                <UiIcon name="chevron" />
                <select
                  aria-label="Сортировка событий"
                  value={sort}
                  onChange={(event) => setSort(event.target.value as Sort)}
                >
                  {Object.entries(sortLabels).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </div>
              <button
                className="icon-button"
                title="Обновить ленту"
                aria-label="Обновить ленту"
                onClick={refresh}
                disabled={loading}
              >
                <UiIcon name="refresh" />
              </button>
              {selectedTopic && (
                <button
                  className="icon-button danger-button"
                  title="Удалить тему"
                  aria-label="Удалить тему"
                  onClick={() => setTopicToDelete(selectedTopic)}
                >
                  <UiIcon name="delete" />
                </button>
              )}
            </div>
          </div>

          <section
            aria-label="События"
            aria-busy={loading}
            className="event-list"
          >
            {showSkeleton ? (
              <div className="event-card" role="status">
                Загрузка событий…
              </div>
            ) : error ? (
              <div className="ui-error" role="alert">
                <strong>Не удалось загрузить ленту</strong>
                <p>{error}</p>
                <button onClick={refresh}>Повторить</button>
              </div>
            ) : visibleEvents.length === 0 ? (
              <div className="event-card feed-empty">
                {hotOnly
                  ? 'Горячих событий пока нет'
                  : topicId === undefined
                    ? 'В ленте пока нет событий'
                    : 'По этой теме пока нет событий'}
              </div>
            ) : (
              visibleEvents.map((event) => (
                <EventCard
                  key={event.id}
                  event={event}
                  isNew={
                    pendingNewEvents.current
                      .get(selectedTopicName)
                      ?.has(event.id) === true
                  }
                />
              ))
            )}
            {hasNextPage && (
              <div ref={nextPageMarker}>
                <button
                  onClick={() => nextPageRequest.current()}
                  disabled={loadingMore}
                >
                  {moreError ? 'Повторить загрузку' : 'Загрузить ещё'}
                </button>
              </div>
            )}
          </section>
        </div>
      </main>
      {newTopicOpen && (
        <CreateTopicModal
          onClose={() => setNewTopicOpen(false)}
          onCreated={(created) => {
            setTopics((previous) =>
              previous.some(({ id }) => id === created.id)
                ? previous
                : [...previous, created],
            );
            selectTopic(created.id);
            setNewTopicOpen(false);
            refresh();
          }}
        />
      )}
      {topicToDelete && (
        <DeleteTopicModal
          topic={topicToDelete}
          onClose={() => setTopicToDelete(undefined)}
          onDeleted={(id) => {
            setTopics((previous) =>
              previous.filter((topic) => topic.id !== id),
            );
            setTopicId((previous) => (previous === id ? undefined : previous));
            setTopicToDelete(undefined);
            refresh();
          }}
        />
      )}
    </div>
  );
}
