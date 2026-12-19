export type ApiFetch = (
  path: `/${string}`,
  init?: RequestInit,
) => Promise<Response>;

export function createApiFetch(
  getToken: () => Promise<string>,
  baseUrl = '/api',
): ApiFetch {
  const base = baseUrl.replace(/\/+$/, '');
  return async (path, init = {}) => {
    if (init.signal?.aborted) throw new Error('Запрос отменён.');
    const token = await getToken();
    if (init.signal?.aborted) throw new Error('Запрос отменён.');
    const headers = new Headers(init.headers);
    headers.set('Authorization', `Bearer ${token}`);
    return fetch(`${base}${path}`, { ...init, headers });
  };
}

export type Topic = {
  id: string;
  text: string;
  createdAt: string;
  notificationsEnabled: boolean;
  generationStatus: 'pending' | 'processing' | 'ready' | 'failed';
};

type Article = {
  id: string;
  title: string;
  canonicalUrl: string;
  publisher: string | null;
  publishedAt: string | null;
};

export type FeedEvent = {
  id: string;
  title: string;
  summaryShort: string | null;
  summaryStandard: string | null;
  newsType: 'current_event' | 'new_information' | null;
  lastMaterialUpdateAt: string;
  readAt: string | null;
  topics: string[];
  topicScores?: Record<string, number>;
  articles: Article[];
};

export type FeedPage = { events: FeedEvent[]; nextCursor: string | null };
export type FeedSidebar = {
  userId: string | null;
  total: number;
  counts: Record<string, number>;
  events: (Pick<FeedEvent, 'id' | 'topics' | 'readAt'> & {
    isHot?: boolean;
    notificationTitle: string | null;
    notificationTopics?: string[];
  })[];
};

export type Sort = 'updated' | 'publishedAt' | 'articleCount';
export const FEED_PAGE_SIZE = 30;

async function loadJson<T>(
  apiFetch: ApiFetch,
  path: `/${string}`,
  signal?: AbortSignal,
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

function requestProfile(apiFetch: ApiFetch, signal?: AbortSignal) {
  return apiFetch('/users/me', { method: 'POST', signal });
}

export async function ensureProfile(apiFetch: ApiFetch, signal?: AbortSignal) {
  const response = await requestProfile(apiFetch, signal);
  if (!response.ok)
    throw new Error(`Запрос профиля вернул HTTP ${response.status}.`);
}

export function getTopics(apiFetch: ApiFetch, signal?: AbortSignal) {
  return loadJson<Topic[]>(apiFetch, '/users/me/topics', signal);
}

export function getFeedSidebar(apiFetch: ApiFetch, signal?: AbortSignal) {
  return loadJson<FeedSidebar>(apiFetch, '/users/me/feed/sidebar', signal);
}

export async function markFeedEventsRead(
  apiFetch: ApiFetch,
  eventIds: string[],
  signal: AbortSignal,
) {
  const response = await apiFetch('/users/me/feed/read', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ eventIds }),
    signal,
  });
  if (!response.ok)
    throw new Error(`API вернул ошибку HTTP ${response.status}.`);
}

export async function markFeedScopeRead(
  apiFetch: ApiFetch,
  topicId: string | undefined,
  signal: AbortSignal,
) {
  const response = await apiFetch(
    topicId === undefined
      ? '/users/me/feed/read/all'
      : `/users/me/feed/topics/${encodeURIComponent(topicId)}/read`,
    { method: 'POST', signal },
  );
  if (!response.ok)
    throw new Error(`API вернул ошибку HTTP ${response.status}.`);
  const { eventIds }: { eventIds: string[] } = await response.json();
  return eventIds;
}

export function getFeedPage(
  apiFetch: ApiFetch,
  {
    sort = 'updated',
    topicId,
    hotOnly,
    cursor,
  }: {
    sort?: Sort;
    topicId?: string;
    hotOnly?: boolean;
    cursor?: string | null;
  } = {},
  signal?: AbortSignal,
) {
  const params = [`limit=${FEED_PAGE_SIZE}`];
  if (sort !== 'updated') params.push(`sort=${encodeURIComponent(sort)}`);
  if (topicId) params.push(`topicId=${encodeURIComponent(topicId)}`);
  if (hotOnly) params.push('hotOnly=true');
  if (cursor) params.push(`cursor=${encodeURIComponent(cursor)}`);
  return loadJson<FeedPage>(
    apiFetch,
    `/users/me/feed/page?${params.join('&')}`,
    signal,
  );
}

export function appendFeedPage(previous: FeedPage, page: FeedPage): FeedPage {
  const known = new Set(previous.events.map(({ id }) => id));
  return {
    events: [
      ...previous.events,
      ...page.events.filter(({ id }) => !known.has(id)),
    ],
    nextCursor: page.nextCursor,
  };
}

export async function createTopic(
  apiFetch: ApiFetch,
  text: string,
  minArticleScore?: number,
  notificationsEnabled?: boolean,
): Promise<Topic> {
  const create = () =>
    apiFetch('/users/me/topics', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: text.trim(),
        minArticleScore,
        notificationsEnabled,
      }),
    });
  let response = await create();
  if (response.status === 404) {
    const profile = await requestProfile(apiFetch);
    if (!profile.ok) throw new Error('Не удалось создать профиль.');
    response = await create();
  }
  if (response.status === 422) {
    throw new Error(
      'Не удалось обработать эту тему. Попробуйте уточнить описание.',
    );
  }
  if (!response.ok)
    throw new Error(`API вернул ошибку HTTP ${response.status}.`);
  return response.json();
}

export async function deleteTopic(apiFetch: ApiFetch, id: string) {
  const response = await apiFetch(
    `/users/me/topics/${encodeURIComponent(id)}`,
    { method: 'DELETE' },
  );
  if (!response.ok)
    throw new Error(`API вернул ошибку HTTP ${response.status}.`);
}

export function topicGenerationPending(topic: Topic) {
  return (
    topic.generationStatus === 'pending' ||
    topic.generationStatus === 'processing'
  );
}

export async function retryTopic(
  apiFetch: ApiFetch,
  id: string,
): Promise<Topic> {
  const response = await apiFetch(
    `/users/me/topics/${encodeURIComponent(id)}/retry`,
    { method: 'POST' },
  );
  if (!response.ok)
    throw new Error(`API вернул ошибку HTTP ${response.status}.`);
  return response.json();
}
