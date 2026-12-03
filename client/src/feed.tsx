import {
  AppstoreOutlined,
  BellOutlined,
  CalendarOutlined,
  DeleteOutlined,
  FileTextOutlined,
  LogoutOutlined,
  PlusOutlined,
  ReloadOutlined,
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
  Layout,
  Menu,
  Select,
  Skeleton,
  Switch,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import { useEffect, useRef, useState } from 'react';
import type { ApiFetch, Topic } from './api';
import { useSession } from './session';
import { CreateTopicModal } from './create-topic-modal';
import { DeleteTopicModal } from './delete-topic-modal';

type Sort = 'updated' | 'publishedAt' | 'articleCount';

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
  const { apiFetch, name, logout } = useSession();
  const [sort, setSort] = useState<Sort>('updated');
  const [hotOnly, setHotOnly] = useState(false);
  const [topicId, setTopicId] = useState<string>();
  const [newTopicOpen, setNewTopicOpen] = useState(false);
  const [topicToDelete, setTopicToDelete] = useState<Topic>();
  const [topics, setTopics] = useState<Topic[]>([]);
  const [topicSort, setTopicSort] = useState<'created' | 'events' | 'unread'>(
    'created',
  );
  const [topicsError, setTopicsError] = useState(false);
  const [revision, setRevision] = useState(0);
  const [events, setEvents] = useState<FeedEvent[]>([]);
  const [newEventIds, setNewEventIds] = useState<Set<string>>(new Set());
  const loadedFeed = useRef<{ topicId: string | undefined } | undefined>(
    undefined,
  );
  const knownEventIds = useRef(new Set<string>());
  const pendingNewEvents = useRef(new Map<string | undefined, Set<string>>());
  const [allEvents, setAllEvents] = useState<FeedEvent[]>();
  const hasFeedBaseline = useRef(false);
  const [unreadTopics, setUnreadTopics] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();

  useEffect(() => {
    const controller = new AbortController();
    setTopicsError(false);
    void loadJson<Topic[]>(apiFetch, '/users/me/topics', controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setTopics(result);
      })
      .catch(() => {
        if (!controller.signal.aborted) setTopicsError(true);
      });
    return () => controller.abort();
  }, [apiFetch, revision]);

  const selectedTopic = topics.find(({ id }) => id === topicId);
  const selectedTopicName = selectedTopic?.text;

  useEffect(() => {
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

    let inFlight = false;
    async function load() {
      if (inFlight) return;
      inFlight = true;
      const previous = loadedFeed.current;
      if (!previous) setLoading(true);
      try {
        const [feed, all] = await Promise.all([
          loadJson<FeedEvent[]>(apiFetch, path, controller.signal),
          topicId === undefined
            ? undefined
            : loadJson<FeedEvent[]>(
                apiFetch,
                '/users/me/feed',
                controller.signal,
              ).catch(() => undefined),
        ]);
        if (!controller.signal.aborted) {
          const globalFeed = topicId === undefined ? feed : all;
          for (const event of [...(globalFeed ?? []), ...feed]) {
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
          const pending = pendingNewEvents.current.get(selectedTopicName);
          const additions = feed
            .filter(({ id }) => pending?.delete(id))
            .map(({ id }) => id);

          if (globalFeed) hasFeedBaseline.current = true;
          setUnreadTopics(
            new Set(
              [...pendingNewEvents.current].flatMap(([name, ids]) =>
                name !== undefined && ids.size > 0 ? [name] : [],
              ),
            ),
          );
          loadedFeed.current = { topicId };
          if (additions.length)
            setNewEventIds((current) => new Set([...current, ...additions]));
          setEvents(feed);
          if (topicId === undefined) setAllEvents(feed);
          else if (all) setAllEvents(all);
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
        inFlight = false;
        if (!controller.signal.aborted) setLoading(false);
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
  }, [apiFetch, sort, topicId, selectedTopicName, revision]);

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
  const sortedTopics = topics.toSorted(
    (a, b) =>
      topicSortRank(b) - topicSortRank(a) ||
      Date.parse(a.createdAt) - Date.parse(b.createdAt),
  );
  const visibleEvents = hotOnly ? events.filter(isHotEvent) : events;

  return (
    <Layout className="feed-shell">
      <aside className="feed-sidebar">
        <div className="feed-brand">
          <span className="brand-icon" aria-hidden="true">
            <FileTextOutlined />
          </span>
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
          <Menu
            mode="inline"
            theme="dark"
            selectedKeys={[topicId === undefined ? 'all' : topicId]}
            onClick={({ key }) => setTopicId(key === 'all' ? undefined : key)}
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
                icon: <TagsOutlined />,
                label: (
                  <span className="topic-menu-item">
                    <span className="topic-name" title={text}>
                      {text}
                    </span>
                    <span className="topic-status">
                      {unreadTopics.has(text) && (
                        <span
                          className="topic-unread-dot"
                          role="img"
                          aria-label="Есть новые события"
                          title="Есть новые события"
                        />
                      )}
                      <span>{topicCounts.get(text) ?? 0}</span>
                    </span>
                  </span>
                ),
              })),
            ]}
          />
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

          <div className="feed-toolbar">
            <Typography.Text type="secondary" aria-live="polite">
              {loading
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
            {loading ? (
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
                  isNew={newEventIds.has(event.id)}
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
          setTopicId(created.id);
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
