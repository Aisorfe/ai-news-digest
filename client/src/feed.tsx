import {
  AppstoreOutlined,
  FileTextOutlined,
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
import { apiFetch } from './api';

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

export function Feed() {
  const [sort, setSort] = useState<Sort>('updated');
  const [topic, setTopic] = useState<string>();
  const [revision, setRevision] = useState(0);
  const [events, setEvents] = useState<FeedEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();

  useEffect(() => {
    const controller = new AbortController();
    const path =
      sort === 'updated'
        ? '/users/me/feed'
        : (`/users/me/feed?sort=${sort}` as const);
    async function load() {
      setLoading(true);
      setError(undefined);
      try {
        const response = await apiFetch(path, { signal: controller.signal });
        if (!response.ok)
          throw new Error(
            response.status === 401
              ? 'Локальная авторизация недоступна. Проверьте, что API запущен с AUTH_MODE=mock.'
              : `API вернул ошибку HTTP ${response.status}.`,
          );
        const feed: FeedEvent[] = await response.json();
        if (!controller.signal.aborted) setEvents(feed);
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
  }, [sort, revision]);

  const topicCounts = new Map<string, number>();
  for (const event of events)
    for (const name of event.topics)
      topicCounts.set(name, (topicCounts.get(name) ?? 0) + 1);
  const topics = [...topicCounts].sort(([a], [b]) => a.localeCompare(b, 'ru'));
  const selectedTopic =
    topic !== undefined && topicCounts.has(topic) ? topic : undefined;
  const visible =
    selectedTopic === undefined
      ? events
      : events.filter((event) => event.topics.includes(selectedTopic));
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
          <div className="sidebar-heading">Темы</div>
          <Menu
            mode="inline"
            theme="dark"
            selectedKeys={[
              selectedTopic === undefined ? 'all' : `topic:${selectedTopic}`,
            ]}
            onClick={({ key }) =>
              setTopic(key === 'all' ? undefined : key.slice('topic:'.length))
            }
            items={[
              {
                key: 'all',
                icon: <AppstoreOutlined />,
                label: (
                  <span className="topic-menu-item">
                    Все события <span>{events.length}</span>
                  </span>
                ),
              },
              ...topics.map(([name, count]) => ({
                key: `topic:${name}`,
                icon: <TagsOutlined />,
                label: (
                  <span className="topic-menu-item">
                    <span className="topic-name" title={name}>
                      {name}
                    </span>
                    <span>{count}</span>
                  </span>
                ),
              })),
            ]}
          />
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
                  : `Событий: ${visible.length}`}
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
            ) : visible.length === 0 ? (
              <Card className="event-card feed-empty">
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description="В ленте пока нет событий"
                />
              </Card>
            ) : (
              visible.map((event) => <EventCard key={event.id} event={event} />)
            )}
          </section>
        </div>
      </Layout.Content>
    </Layout>
  );
}
