import {
  AppstoreOutlined,
  FileTextOutlined,
  PlusOutlined,
  ReloadOutlined,
  TagsOutlined,
} from '@ant-design/icons';
import {
  Alert,
  Avatar,
  Button,
  Card,
  Collapse,
  Empty,
  Layout,
  Menu,
  Select,
  Skeleton,
  Tag,
  Typography,
} from 'antd';
import { useEffect, useState } from 'react';
import { apiFetch, type Topic } from './api';
import { CreateTopicModal } from './create-topic-modal';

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
  summary: string | null;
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

function EventCard({ event }: { event: FeedEvent }) {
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
      <Card className="event-card">
        <div className="event-meta">
          <div className="event-topics">
            {event.topics.map((topic) => (
              <Tag key={topic}>{topic}</Tag>
            ))}
          </div>
          <time dateTime={new Date(eventDate).toISOString()}>
            {dateFormat.format(eventDate)}
          </time>
        </div>
        <Typography.Title className="event-title" level={2}>
          {event.summary?.trim() || event.title}
        </Typography.Title>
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
  path: `/${string}`,
  signal: AbortSignal,
): Promise<T> {
  const response = await apiFetch(path, { signal });
  if (!response.ok) {
    throw new Error(
      response.status === 401
        ? 'Локальная авторизация недоступна. Проверьте, что API запущен с AUTH_MODE=mock.'
        : `API вернул ошибку HTTP ${response.status}.`,
    );
  }
  return response.json();
}

export function Feed() {
  const [sort, setSort] = useState<Sort>('updated');
  const [topicId, setTopicId] = useState<string>();
  const [newTopicOpen, setNewTopicOpen] = useState(false);
  const [topics, setTopics] = useState<Topic[]>([]);
  const [topicsError, setTopicsError] = useState(false);
  const [revision, setRevision] = useState(0);
  const [events, setEvents] = useState<FeedEvent[]>([]);
  const [allEvents, setAllEvents] = useState<FeedEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();

  useEffect(() => {
    const controller = new AbortController();
    setTopicsError(false);
    void loadJson<Topic[]>('/users/me/topics', controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setTopics(result);
      })
      .catch(() => {
        if (!controller.signal.aborted) setTopicsError(true);
      });
    return () => controller.abort();
  }, [revision]);

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams();
    if (sort !== 'updated') params.set('sort', sort);
    if (topicId !== undefined) params.set('topicId', topicId);
    const path = params.size
      ? (`/users/me/feed?${params}` as const)
      : '/users/me/feed';

    async function load() {
      setLoading(true);
      setError(undefined);
      try {
        const feed = await loadJson<FeedEvent[]>(path, controller.signal);
        if (!controller.signal.aborted) {
          setEvents(feed);
          if (topicId === undefined) setAllEvents(feed);
        }
      } catch (cause) {
        if (!controller.signal.aborted)
          setError(
            cause instanceof TypeError
              ? 'Проверьте, что локальный API запущен.'
              : cause instanceof Error
                ? cause.message
                : 'Повторите попытку.',
          );
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    void load();
    return () => controller.abort();
  }, [sort, topicId, revision]);

  useEffect(() => {
    if (topicId === undefined) return;
    const controller = new AbortController();
    void loadJson<FeedEvent[]>('/users/me/feed', controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setAllEvents(result);
      })
      .catch(() => {
        // The selected feed and topic list remain usable with the last counts.
      });
    return () => controller.abort();
  }, [topicId, revision]);

  const topicCounts = new Map<string, number>();
  for (const event of allEvents)
    for (const name of event.topics)
      topicCounts.set(name, (topicCounts.get(name) ?? 0) + 1);
  const refresh = () => setRevision((value) => value + 1);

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
            <span>Темы</span>
            <Button
              type="text"
              size="small"
              className="add-topic-button"
              icon={<PlusOutlined />}
              onClick={() => setNewTopicOpen(true)}
            >
              Новая тема
            </Button>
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
                    Все события <span>{allEvents.length}</span>
                  </span>
                ),
              },
              ...topics.map(({ id, text }) => ({
                key: id,
                icon: <TagsOutlined />,
                label: (
                  <span className="topic-menu-item">
                    <span className="topic-name" title={text}>
                      {text}
                    </span>
                    <span>{topicCounts.get(text) ?? 0}</span>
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
              Моя лента
            </Typography.Title>
            <div className="feed-user">
              <Avatar size={32}>A</Avatar>
              <span>local-alice</span>
            </div>
          </header>

          <div className="feed-toolbar">
            <Typography.Text type="secondary" aria-live="polite">
              {loading
                ? 'Загрузка событий…'
                : error
                  ? ''
                  : `Событий: ${events.length}`}
            </Typography.Text>
            <div className="feed-controls">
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
            ) : events.length === 0 ? (
              <Card className="event-card feed-empty">
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description={
                    topicId === undefined
                      ? 'В ленте пока нет событий'
                      : 'По этой теме пока нет событий'
                  }
                />
              </Card>
            ) : (
              events.map((event) => <EventCard key={event.id} event={event} />)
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
    </Layout>
  );
}
