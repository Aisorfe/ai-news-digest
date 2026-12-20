import {
  articleCountLabel,
  dateFormat,
  getEventDate,
  isHotEvent,
  sortLabels,
} from './feed-presentation';
import { UiIcon } from './ui-icon';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  appendFeedPage,
  FEED_PAGE_SIZE,
  getTopics,
  retryTopic,
  topicGenerationPending,
  getFeedSidebar,
  getFeedPage,
  type FeedEvent,
  type FeedPage,
  type FeedSidebar,
  type Sort,
  type Topic,
} from './api';
import { useSession } from './session';
import { CreateTopicModal } from './create-topic-modal';
import { DeleteTopicModal } from './delete-topic-modal';
import { WorkerStatusModal } from './worker-status-modal';
import { EventHeading } from './event-heading';
import { useWebFeedReadQueue, useMarkCardRead } from './feed-read';
const showTopicSearch = false;

type TopicSort = 'created' | 'events' | 'unread';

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

function EventCard({
  event,
  unread,
  scope,
  markRead,
}: {
  event: FeedEvent;
  unread: boolean;
  scope: string;
  markRead: (id: string) => void;
}) {
  const card = useRef<HTMLElement>(null);
  useMarkCardRead(card, event.id, unread, scope, markRead);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const detailsId = `event-details-${event.id}`;
  const eventDate = getEventDate(event);

  return (
    <article
      ref={card}
      className={unread ? 'event-card event-card-new' : 'event-card'}
    >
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
          {unread && <span className="event-tag new-event-tag">Новое</span>}
          {event.newsType === 'new_information' && (
            <span className="event-tag new-information-tag">
              Новые подробности
            </span>
          )}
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

export function Feed() {
  const { apiFetch, name, logout, preferenceScope } = useSession();
  const preferencesKey = `ai-news-digest:feed:${preferenceScope}`;
  const { optimisticReads, markRead } = useWebFeedReadQueue(
    apiFetch,
    preferenceScope ? `${preferencesKey}:read-queue` : '',
  );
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
  const [topicRevision, setTopicRevision] = useState(0);
  const [feedPage, setFeedPage] = useState<{
    key: string;
    page: FeedPage;
    refresh: boolean;
  }>();
  const eventList = useRef<HTMLElement>(null);
  const displayedPage = useRef<{ key: string; page: FeedPage } | undefined>(
    undefined,
  );
  const cachedPages = useRef(new Map<string, FeedPage>());
  const nextPageRequest = useRef<() => void>(() => undefined);
  const nextPageMarker = useRef<HTMLDivElement>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState(false);
  const [sidebar, setSidebar] = useState<FeedSidebar>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();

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
    void getTopics(apiFetch, controller.signal)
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
  }, [apiFetch, revision, topicRevision, restoringTopic]);

  const generating = topics.some(topicGenerationPending);
  useEffect(() => {
    if (!generating) return;
    const timer = window.setTimeout(
      () => setTopicRevision((value) => value + 1),
      4000,
    );
    return () => window.clearTimeout(timer);
  }, [generating, revision, topicRevision]);
  const [retryError, setRetryError] = useState(false);
  async function retryGeneration(id: string) {
    setRetryError(false);
    try {
      const updated = await retryTopic(apiFetch, id);
      setTopics((current) =>
        current.map((topic) => (topic.id === id ? updated : topic)),
      );
      setRevision((value) => value + 1);
    } catch {
      setRetryError(true);
    }
  }
  const selectedTopic = topics.find(({ id }) => id === topicId);

  useEffect(() => {
    const controller = new AbortController();
    let inFlight = false;
    async function refreshIndex() {
      if (inFlight || document.visibilityState !== 'visible') return;
      inFlight = true;
      try {
        const index = await getFeedSidebar(apiFetch, controller.signal);
        if (controller.signal.aborted) return;
        setSidebar(index);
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
  }, [apiFetch, revision]);

  const feedKey = JSON.stringify([topicId, sort, hotOnly]);
  useEffect(() => {
    if (restoringTopic) return;
    const controller = new AbortController();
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
      }
      try {
        const page = await getFeedPage(
          apiFetch,
          {
            sort,
            topicId,
            hotOnly,
            cursor: append ? current?.nextCursor : null,
          },
          controller.signal,
        );
        if (controller.signal.aborted) return;
        const previous = current;
        if (append && previous) {
          current = appendFeedPage(previous, page);
        } else if (
          !firstLoad &&
          previous &&
          previous.events.length > FEED_PAGE_SIZE
        ) {
          current = appendFeedPage(page, previous);
        } else {
          current = page;
        }
        cachedPages.current.delete(feedKey);
        cachedPages.current.set(feedKey, current);
        if (cachedPages.current.size > 10) {
          const oldestKey = cachedPages.current.keys().next().value;
          if (oldestKey !== undefined) cachedPages.current.delete(oldestKey);
        }
        setFeedPage({ key: feedKey, page: current, refresh: !append });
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
  useLayoutEffect(() => {
    const previous = displayedPage.current;
    displayedPage.current = currentPage
      ? { key: feedKey, page: currentPage }
      : undefined;
    if (
      !currentPage ||
      previous?.key !== feedKey ||
      previous.page === currentPage ||
      feedPage?.page !== currentPage ||
      !feedPage.refresh ||
      document.visibilityState !== 'visible' ||
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    )
      return;

    const list = eventList.current;
    if (!list) return;
    const gap = getComputedStyle(list).rowGap;
    const known = new Set(previous.page.events.map(({ id }) => id));
    for (const element of list.querySelectorAll<HTMLElement>(
      ':scope > [data-event-id]',
    )) {
      if (known.has(element.dataset.eventId ?? '')) continue;
      element.animate(
        [
          {
            height: '0px',
            marginBlockEnd: element.nextElementSibling ? `-${gap}` : '0px',
            opacity: 0,
            overflow: 'hidden',
          },
          {
            height: `${element.scrollHeight}px`,
            marginBlockEnd: '0px',
            opacity: 1,
            overflow: 'hidden',
          },
        ],
        { duration: 300, easing: 'cubic-bezier(0.2, 0, 0, 1)' },
      );
    }
  }, [currentPage, feedKey, feedPage]);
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

  const unreadTopics = new Set<string>();
  const sidebarReadIds = new Set<string>();
  for (const { id, readAt, topics } of sidebar?.events ?? []) {
    if (readAt != null) sidebarReadIds.add(id);
    else if (!optimisticReads.has(id))
      for (const topic of topics) unreadTopics.add(topic);
  }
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
            {sortedTopics.map(({ id, text, generationStatus }) => (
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
                    {generationStatus === 'failed'
                      ? 'Ошибка'
                      : generationStatus === 'pending' ||
                          generationStatus === 'processing'
                        ? 'Настройка…'
                        : (topicCounts.get(text) ?? 0)}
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
            ref={eventList}
            aria-label="События"
            aria-busy={loading}
            className="event-list"
          >
            {selectedTopic && topicGenerationPending(selectedTopic) ? (
              <div className="event-card feed-empty" role="status">
                Настраиваем поиск…
              </div>
            ) : selectedTopic?.generationStatus === 'failed' ? (
              <div className="event-card feed-empty" role="alert">
                <p>Не удалось настроить поиск</p>
                <button onClick={() => void retryGeneration(selectedTopic.id)}>
                  Повторить
                </button>
                {retryError && <p>Не удалось повторить настройку</p>}
              </div>
            ) : showSkeleton ? (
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
                <div
                  key={event.id}
                  data-event-id={event.id}
                  className="event-row"
                >
                  <EventCard
                    event={event}
                    unread={
                      event.readAt == null &&
                      !sidebarReadIds.has(event.id) &&
                      !optimisticReads.has(event.id)
                    }
                    scope={feedKey}
                    markRead={markRead}
                  />
                </div>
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
            if (topicId === id) selectTopic(undefined);
            setTopicToDelete(undefined);
            refresh();
          }}
        />
      )}
    </div>
  );
}
