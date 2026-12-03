import {
  AppstoreOutlined,
  BellOutlined,
  BugOutlined,
  CalendarOutlined,
  DeleteOutlined,
  FileTextOutlined,
  LogoutOutlined,
  PlusOutlined,
  ReloadOutlined,
  SearchOutlined,
  SortDescendingOutlined,
  TagsOutlined,
} from '@ant-design/icons';
import {
  Alert,
  Avatar,
  Button,
  Card,
  Collapse,
  Dropdown,
  Empty,
  Input,
  Layout,
  Menu,
  Select,
  Skeleton,
  Switch,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ApiFetch, Topic } from './api';
import { useSession } from './session';
import { CreateTopicModal } from './create-topic-modal';
import { DeleteTopicModal } from './delete-topic-modal';
import { WorkerStatusModal } from './worker-status-modal';

type Sort = 'updated' | 'publishedAt' | 'articleCount';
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
    <article>
      <Card className={isNew ? 'event-card event-card-new' : 'event-card'}>
        <div className="event-meta">
          <div className="event-topics">
            {isHotEvent(event) && (
              <span
                role="img"
                aria-label="Горячее событие"
                title="Больше трёх статей"
              >
                🔥
              </span>
            )}
            {isNew && <Tag className="new-event-tag">Новое</Tag>}
            {event.topics.map((topic) => (
              <Tag key={topic}>{topic}</Tag>
            ))}
          </div>
          <time dateTime={new Date(eventDate).toISOString()}>
            {dateFormat.format(eventDate)}
          </time>
        </div>
        <Typography.Title className="event-title" level={2}>
          {event.summaryShort?.trim() || event.title}
        </Typography.Title>
        {event.summaryStandard?.trim() && (
          <>
            <Button
              type="link"
              size="small"
              className="event-details-toggle"
              aria-expanded={detailsOpen}
              aria-controls={detailsId}
              onClick={() => setDetailsOpen((open) => !open)}
            >
              {detailsOpen ? 'Скрыть детали' : 'Показать детали'}
            </Button>
            <div id={detailsId} hidden={!detailsOpen}>
              <Typography.Paragraph className="event-summary">
                {event.summaryStandard}
              </Typography.Paragraph>
            </div>
          </>
        )}
        {event.articles.length > 0 && (
          <Collapse
            className="event-sources"
            ghost
            items={[
              {
                key: 'sources',
                label: (
                  <span className="sources-label">
                    <FileTextOutlined />{' '}
                    {articleCountLabel(event.articles.length)}
                  </span>
                ),
                children: (
                  <ul className="source-list">
                    {event.articles.map((article) => (
                      <li key={article.id}>
                        <Typography.Link
                          href={article.canonicalUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          {article.title}
                        </Typography.Link>
                        <Typography.Text type="secondary">
                          {[
                            article.publisher,
                            article.publishedAt &&
                              dateFormat.format(new Date(article.publishedAt)),
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </Typography.Text>
                      </li>
                    ))}
                  </ul>
                ),
              },
            ]}
          />
        )}
      </Card>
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
  const [events, setEvents] = useState<FeedEvent[]>([]);
  const [newEventIds, setNewEventIds] = useState<Set<string>>(new Set());
  const loadedFeed = useRef<{ topicId: string | undefined } | undefined>(
    undefined,
  );
  const [initialUnread] = useState(() => readFeedUnread(unreadKey));
  const knownEventIds = useRef(initialUnread.known);
  const pendingNewEvents = useRef(initialUnread.pending);
  const [allEvents, setAllEvents] = useState<FeedEvent[]>();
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
    if (restoringTopic) return;
    const controller = new AbortController();
    const params = new URLSearchParams();
    if (sort !== 'updated') params.set('sort', sort);
    if (topicId !== undefined) params.set('topicId', topicId);
    const path = params.size
      ? (`/users/me/feed?${params}` as const)
      : '/users/me/feed';

    if (loadedFeed.current?.topicId !== topicId) {
      loadedFeed.current = undefined;
      setNewEventIds(new Set());
    }

    function registerEvents(feed: FeedEvent[], isGlobal = false) {
      for (const event of feed) {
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
      if (isGlobal) {
        hasFeedBaseline.current = true;
        setAllEvents(feed);
      }
      syncUnread();
    }

    let inFlight = false;
    async function load() {
      if (inFlight) return;
      inFlight = true;
      const previous = loadedFeed.current;
      if (!previous) setLoading(true);
      const globalRefresh =
        topicId === undefined
          ? undefined
          : loadJson<FeedEvent[]>(apiFetch, '/users/me/feed', controller.signal)
              .then((feed) => {
                if (!controller.signal.aborted) registerEvents(feed, true);
              })
              .catch(() => undefined);
      try {
        const feed = await loadJson<FeedEvent[]>(
          apiFetch,
          path,
          controller.signal,
        );
        if (!controller.signal.aborted) {
          registerEvents(feed, topicId === undefined);
          const pending = pendingNewEvents.current.get(selectedTopicName);
          loadedFeed.current = { topicId };
          setNewEventIds(
            new Set(
              feed.filter(({ id }) => pending?.has(id)).map(({ id }) => id),
            ),
          );
          setEvents(feed);
          setError(undefined);
        }
      } catch (cause) {
        if (!controller.signal.aborted && !previous)
          setError(
            cause instanceof TypeError
              ? 'Проверьте, что локальный API запущен.'
              : cause instanceof Error
                ? cause.message
                : 'Повторите попытку.',
          );
      } finally {
        if (!controller.signal.aborted) setLoading(false);
        await globalRefresh;
        inFlight = false;
      }
    }
    const refreshVisible = () => {
      if (document.visibilityState === 'visible') void load();
    };
    void load();
    const timer = window.setInterval(refreshVisible, 30_000);
    document.addEventListener('visibilitychange', refreshVisible);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refreshVisible);
    };
  }, [
    apiFetch,
    sort,
    topicId,
    selectedTopicName,
    revision,
    restoringTopic,
    syncUnread,
  ]);

  const topicCounts = new Map<string, number>();
  for (const event of allEvents ?? [])
    for (const name of event.topics)
      topicCounts.set(name, (topicCounts.get(name) ?? 0) + 1);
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
  const topicSearchQuery = topicSearch.trimStart().toLowerCase();
  const sortedTopics = topics
    .filter(({ text }) => text.toLowerCase().includes(topicSearchQuery))
    .sort(
      (a, b) =>
        topicSortRank(b) - topicSortRank(a) ||
        Date.parse(a.createdAt) - Date.parse(b.createdAt),
    );
  const hasLoadedSelection =
    loadedFeed.current !== undefined && loadedFeed.current.topicId === topicId;
  const cachedEvents = hasLoadedSelection
    ? undefined
    : allEvents?.filter(
        (event) =>
          topicId === undefined ||
          (selectedTopicName !== undefined &&
            event.topics.includes(selectedTopicName)),
      );
  const eventSortValue = (event: FeedEvent) => {
    if (sort === 'articleCount') return event.articles.length;
    if (sort === 'publishedAt') {
      return Math.max(
        Number.MIN_SAFE_INTEGER,
        ...event.articles.map(({ publishedAt }) =>
          publishedAt ? Date.parse(publishedAt) : Number.MIN_SAFE_INTEGER,
        ),
      );
    }
    return Date.parse(event.lastMaterialUpdateAt);
  };
  const displayEvents =
    cachedEvents?.sort((a, b) => eventSortValue(b) - eventSortValue(a)) ??
    (hasLoadedSelection ? events : []);
  const visibleEvents = hotOnly
    ? displayEvents.filter(isHotEvent)
    : displayEvents;
  const showSkeleton =
    (loading || !hasLoadedSelection) && !error && !cachedEvents?.length;
  const selectTopic = (nextTopicId: string | undefined) => {
    if (nextTopicId === topicId) return;
    if (!error && (hasLoadedSelection || cachedEvents?.length)) {
      const pending = pendingNewEvents.current.get(selectedTopicName);
      for (const { id } of visibleEvents) pending?.delete(id);
      syncUnread();
    }
    setError(undefined);
    setTopicId(nextTopicId);
  };

  return (
    <Layout className="feed-shell">
      <aside className="feed-sidebar">
        <div className="feed-brand">
          <img className="brand-icon" src="/favicon.svg" alt="" />
          <span>AI News Digest</span>
        </div>
        <nav aria-label="Темы ленты">
          <div className="sidebar-heading">
            <div className="sidebar-topic-label">
              <span>Темы ({topics.length})</span>
              <Tooltip title="Новая тема">
                <Button
                  type="text"
                  size="small"
                  className="add-topic-button"
                  icon={<PlusOutlined />}
                  aria-label="Новая тема"
                  onClick={() => setNewTopicOpen(true)}
                />
              </Tooltip>
            </div>
            <div
              className="topic-sort"
              role="group"
              aria-label="Сортировка тем"
            >
              <Tooltip title="По дате создания">
                <Button
                  type="text"
                  size="small"
                  icon={<CalendarOutlined />}
                  aria-label="По дате создания"
                  aria-pressed={topicSort === 'created'}
                  onClick={() => setTopicSort('created')}
                />
              </Tooltip>
              <Tooltip title="По количеству событий">
                <Button
                  type="text"
                  size="small"
                  icon={<SortDescendingOutlined />}
                  aria-label="По количеству событий"
                  aria-pressed={topicSort === 'events'}
                  onClick={() => setTopicSort('events')}
                />
              </Tooltip>
              <Tooltip title="С новыми событиями сначала">
                <Button
                  type="text"
                  size="small"
                  icon={<BellOutlined />}
                  aria-label="С новыми событиями сначала"
                  aria-pressed={topicSort === 'unread'}
                  onClick={() => setTopicSort('unread')}
                />
              </Tooltip>
            </div>
          </div>
          <div className="sidebar-topic-search">
            <Input
              allowClear
              size="small"
              prefix={<SearchOutlined />}
              placeholder="Поиск по темам"
              aria-label="Поиск по темам"
              value={topicSearch}
              onChange={(event) => setTopicSearch(event.target.value)}
            />
          </div>
          <Menu
            mode="inline"
            theme="dark"
            selectedKeys={[topicId === undefined ? 'all' : topicId]}
            onClick={({ key }) => selectTopic(key === 'all' ? undefined : key)}
            items={[
              {
                key: 'all',
                icon: <AppstoreOutlined />,
                label: (
                  <span className="topic-menu-item">
                    Все события <span>{allEvents?.length ?? 0}</span>
                  </span>
                ),
              },
              ...sortedTopics.map(({ id, text }) => ({
                key: id,
                icon: (
                  <span className="topic-menu-icon">
                    {unreadTopics.has(text) && (
                      <span
                        className="topic-unread-dot"
                        role="img"
                        aria-label="Есть новые события"
                        title="Есть новые события"
                      />
                    )}
                    <TagsOutlined />
                  </span>
                ),
                label: (
                  <span className="topic-menu-item">
                    <span className="topic-name" title={text}>
                      {text}
                    </span>
                    <span className="topic-status">
                      {topicCounts.get(text) ?? 0}
                    </span>
                  </span>
                ),
              })),
            ]}
          />
          {!topicsError && topicSearchQuery && sortedTopics.length === 0 && (
            <div className="sidebar-topic-search-empty">Темы не найдены</div>
          )}
          {topicsError && (
            <Alert
              type="error"
              title="Не удалось загрузить темы"
              action={
                <Button size="small" onClick={refresh}>
                  Повторить
                </Button>
              }
            />
          )}
        </nav>
      </aside>

      <Layout.Content className="feed-content">
        <div className="feed-inner">
          <header className="feed-header">
            <Typography.Title className="feed-title">
              {selectedTopic?.text ?? 'Все события'}
            </Typography.Title>
            <div className="feed-user">
              <Tooltip title="Диагностика воркера">
                <Button
                  type="text"
                  icon={<BugOutlined />}
                  aria-label="Диагностика воркера"
                  onClick={() => setWorkerStatusOpen(true)}
                />
              </Tooltip>
              <Dropdown
                trigger={['click']}
                placement="bottomRight"
                menu={{
                  items: [
                    { key: 'logout', label: 'Выйти', icon: <LogoutOutlined /> },
                  ],
                  onClick: () => void logout?.(),
                }}
                disabled={!logout}
              >
                <button
                  type="button"
                  className="feed-user-trigger"
                  aria-haspopup={logout ? 'menu' : undefined}
                  disabled={!logout}
                >
                  <Avatar size={32}>{name.slice(0, 1).toUpperCase()}</Avatar>
                  <span className="feed-user-name" title={name}>
                    {name}
                  </span>
                </button>
              </Dropdown>
            </div>
          </header>
          {workerStatusOpen && (
            <WorkerStatusModal
              apiFetch={apiFetch}
              onClose={() => setWorkerStatusOpen(false)}
            />
          )}

          <div className="feed-toolbar">
            <Typography.Text type="secondary" aria-live="polite">
              {showSkeleton
                ? 'Загрузка событий…'
                : error
                  ? ''
                  : `Событий: ${visibleEvents.length}`}
            </Typography.Text>
            <div className="feed-controls">
              <label className="hot-filter">
                <Switch
                  checked={hotOnly}
                  onChange={setHotOnly}
                  aria-label="Только горячие"
                />
                <span>Только горячие</span>
              </label>
              <Select<Sort>
                aria-label="Сортировка событий"
                value={sort}
                onChange={setSort}
                popupMatchSelectWidth={false}
                virtual={false}
                options={[
                  { value: 'updated', label: 'По обновлению' },
                  { value: 'publishedAt', label: 'По дате публикации' },
                  { value: 'articleCount', label: 'По числу статей' },
                ]}
              />
              <Button
                icon={<ReloadOutlined />}
                aria-label="Обновить ленту"
                title="Обновить ленту"
                onClick={refresh}
                loading={loading}
              />
              {selectedTopic && (
                <Button
                  danger
                  icon={<DeleteOutlined />}
                  aria-label="Удалить тему"
                  title="Удалить тему"
                  onClick={() => setTopicToDelete(selectedTopic)}
                />
              )}
            </div>
          </div>

          <section
            aria-label="События"
            aria-busy={loading}
            className="event-list"
          >
            {showSkeleton ? (
              <>
                {[0, 1, 2].map((slot) => (
                  <Card key={slot} className="event-card">
                    <Skeleton active paragraph={{ rows: 2 }} />
                  </Card>
                ))}
              </>
            ) : error ? (
              <Alert
                type="error"
                showIcon
                title="Не удалось загрузить ленту"
                description={error}
                action={<Button onClick={refresh}>Повторить</Button>}
              />
            ) : visibleEvents.length === 0 ? (
              <Card className="event-card feed-empty">
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description={
                    hotOnly
                      ? 'Горячих событий пока нет'
                      : topicId === undefined
                        ? 'В ленте пока нет событий'
                        : 'По этой теме пока нет событий'
                  }
                />
              </Card>
            ) : (
              visibleEvents.map((event) => (
                <EventCard
                  key={event.id}
                  event={event}
                  isNew={
                    hasLoadedSelection
                      ? newEventIds.has(event.id)
                      : pendingNewEvents.current
                          .get(selectedTopicName)
                          ?.has(event.id) === true
                  }
                />
              ))
            )}
          </section>
        </div>
      </Layout.Content>
      <CreateTopicModal
        open={newTopicOpen}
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
    </Layout>
  );
}
